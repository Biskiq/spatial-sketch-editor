/**
 * G4 Stage 6b WS9 · light paths traced on the GPU against the CPU that defines them.
 *
 *   node apps/editor/tests/e2e/g4-stage-6b/gpu-photons/photons.mjs
 *
 * Both trace the same planned roots with the same random numbers, so what is left between them is
 * single precision: a path that passes an edge on its other side, or a draw that falls the other
 * way. Where two surfaces lie in one plane, as a wall's top and the lid on it, rounding decides on
 * the CPU too which of them is met, so a World that has such places may differ in more paths. That
 * only excuses paths whose light stays where it was: light that lands in other cells is limited by
 * itself, whatever the total. `ONLY=<part>` and `WORLDS=<names>` choose what is compared. `GROUPS=<n>` allows no more groups along one dimension. Needs WebGPU. `KEEP=<folder>` keeps the planned solves and reuses them.
 */
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
	cachedArtifact,
	hostReadiness,
	QEI_SEMANTICS,
	sha256,
	stableJson,
	storeRoot,
} from '../../../../../../tools/qualification/qei.mjs';
import { acquireLease, preflightResources } from '../../../../../../tools/qualification/coord.mjs';
import { fewGroups, GROUPS } from '../few-groups.mjs';
import { generatorOf } from '../generator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const editor = resolve(here, '../../../..');
const repo = resolve(editor, '../..');
const run = promisify(execFile);
const req = createRequire(join(editor, 'package.json'));

/** Roots that take another path: in a World without surfaces in one plane, and in one with them. */
const APART = { samples: 0.001, profiled: 0.001, gallery: 0.03, misty: 0.03 };
/** Blocks of 256 roots that are compared of each light: enough that no single path weighs much in a gallery. */
const BLOCKS = { samples: 64, profiled: 64, gallery: 256, misty: 256 };
const LIMITS = {
	/** Roots the GPU gives back. */
	returned: 0.01,
	/** Light that is neither landed, lost nor accounted for. */
	balance: 1e-5,
	/** Light on the receivers, beyond three standard errors of the paired difference. */
	light: 0.001,
	/** Light that lands in another cell, which a total does not show. */
	moved: 0.002,
};

/** The same for cells that gather. */
const GATHER = { apart: 0.02, shown: 1e-4, glossy: 0.002 };

/** The integral's own cells in the planes, off the sums of this thread: the step of a plane's integers. */
const OWNED = 1e-6;

/** Evidence by sheet, GPU against CPU, as a share of the sheet's own. */
const SHEETS = 0.01;

/** Light that the GPU adds up itself: in other cells than on the CPU, in all, and in the ledger. */
/** Most that light which stays on the GPU may be off, over the largest value of its kind: 32-bit sums, then pages. */
const LIGHT = { gathered: 1e-6, 'gathered moments': 1e-6, 'gathered shown': 1e-6, 'gathered sheets': 1e-5, other: 1e-6 };
/** What the pilots of a plan add up to on the GPU: beside the same rows in double precision, then the CPU's own roots. */
const PILOTS = { sums: 1e-4, variances: 1e-3, moved: 0.01 };
const RESIDENT = { samples: { moved: 0.002, total: 0.001 }, profiled: { moved: 0.002, total: 0.001 }, gallery: { moved: 0.005, total: 0.001 }, misty: { moved: 0.005, total: 0.001 } };

/**
 * Ordinary rays, as shares of those cast. `sure`: another surface is met far from any edge, which
 * rounding does not explain. A shadow sample is open or not, so none may differ surely.
 */
const RAYS = {
	rows: { apart: 1e-3, sure: 0, distance: 1e-3, tint: 1e-3 },
	points: { apart: 0.02, sure: 2e-5, distance: 1e-3, tint: 1e-3 },
	shadows: { apart: 1e-3, sure: 0, distance: 0, tint: 0 },
};
/** What comes through dark sheets: how far off it may be as a share of itself, and how faint it must get. */
const FAINT = { share: 1e-3, under: 2.38e-7 };
/**
 * Display rays that stay on the GPU. Carried through edits they say what new ones say, to the bit.
 * `host`: light that the host gathers in 64 bits, as a share of the brightest; a half float has 11 bits.
 */
/** Exchange rays on the device make the operator of those on the host: to the last bit where there is no fog, which the device takes off each ray in 32 bits. */
/** Light with a caustic: no further off than was proved, by whoever solves it, near and far. */
const coupledRight = ({ name, gpu, exact, hostExact = exact, peak, assembled, remote }) => gpu.status === 'converged' && gpu.near && (name !== 'alone' || gpu.device) && gpu.error <= gpu.bound + exact && gpu.endToEndError <= gpu.bound + hostExact && assembled <= 1e-3 * peak
	// Far from the caustic there are patches, and their light is as right as the tolerance asks of all.
	&& remote.patches > 0 && remote.error <= gpu.bound + exact && remote.endToEndError <= gpu.bound + hostExact && remote.error <= 1e-3 * remote.peak + exact && remote.endToEndError <= 1e-3 * remote.peak + hostExact;
/** Light that comes straight from sky and lamps, as a share of the most: the device adds up that of the sky in 32 bits. */
const FIRST = 1e-6;
const exchangeSame = (world, of) => of?.there && of.lamps && of.castsDiffer + of.acceptedDiffer + of.linksDiffer === 0 && (world === 'misty' ? of.valuesApart < 1e-6 : of.valuesDiffer === 0) && of.firstApart < FIRST && of.firstLocal?.ok && of.skyLocal?.ok && of.lampLocal?.ok && of.parityNegatives?.allCaught && of.device && of.deviceApart < 1e-4 && of.seenApart < 1e-6 && of.lightApart < 2e-3 && of.spectral.links === 0 && of.spectral.apart < 1e-4 && of.coupled.length === 2 && of.coupled.every(coupledRight) && of.held && of.solve.device && of.solve.status === 'converged' && of.solve.error <= of.solve.bound + of.solve.exact;
const DISPLAY = { product: 0, host: 2e-3, parts: 1e-5, hostRays: 1e-4 };
/** Roots of a replicate that a solve traces after its first look: more than one slice of the GPU's. */
const PREFIX = 28_672;
/** Kinds of light that the GPU must add up itself in each World, and the roots that it may leave. */
const ACCEPTED = { samples: ['distant', 'point', 'rect'], profiled: ['distant', 'point', 'rect'], gallery: ['distant', 'point', 'sky'], misty: ['distant', 'point', 'sky'] };
/** Roots of a replicate where not the usual 1024: behind clouds the sun lights so few cells with these that one path on an edge is 2 % of it. */
const RESIDENT_ROOTS = { misty: 4096 };
const UNDECIDED = 0.01;

const keep = process.env.KEEP;
const noCache = process.env.NO_CACHE === '1' || process.argv.includes('--no-cache');
const noLock = process.env.NO_LOCK === '1' || process.argv.includes('--no-lock');
const planOnly = process.env.PLAN === '1' || process.argv.includes('--plan');
const store = storeRoot(repo, 'g4-stage-6b-gpu-photons');
const WORLDS = ['samples', 'profiled', 'gallery', 'misty', 'far'];
const LIT = ['samples', 'profiled', 'gallery', 'misty'];
/** The Worlds that each part looks at; `null` where it needs none. */
const PARTS = {
	rays: LIT,
	display: LIT.filter((name) => name !== 'profiled'),
	gather: ['gallery', 'misty'],
	'gather-repair': ['gallery', 'misty'],
	'gather-owned': ['gallery'],
	'gather-fallback': null,
	points: null,
	sheets: null,
	light: LIT,
	pilots: LIT,
	resident: LIT,
	launch: ['far'],
	replay: LIT,
	repair: ['samples'],
	'resident-repair': ['samples'],
	certify: null,
	retain: null,
	balance: null,
	compare: LIT,
};
let onlyList = null;
if (process.env.ONLY !== undefined) {
	onlyList = [...new Set(process.env.ONLY.split(',').map((s) => s.trim()).filter(Boolean))];
	if (onlyList.length === 0) {
		console.error(`ONLY is empty; expected comma-separated subset of ${Object.keys(PARTS).join(', ')}.`);
		process.exit(2);
	}
	for (const part of onlyList) {
		if (!Object.hasOwn(PARTS, part)) {
			console.error(`ONLY=${part} is none of ${Object.keys(PARTS).join(', ')}.`);
			process.exit(2);
		}
	}
}
const asked =
	process.env.WORLDS === undefined
		? WORLDS
		: [...new Set(process.env.WORLDS.split(',').map((s) => s.trim()).filter(Boolean))];
if (asked.length === 0) {
	console.error(`WORLDS is empty; expected comma-separated subset of ${WORLDS.join(', ')}.`);
	process.exit(2);
}
for (const name of asked) {
	if (!WORLDS.includes(name)) {
		console.error(`WORLDS names ${JSON.stringify(name)}, which is none of ${WORLDS.join(', ')}.`);
		process.exit(2);
	}
}
const parts = onlyList ?? Object.keys(PARTS);
/** Worlds that a part of this run looks at. The others are not planned. */
const names = asked.filter((name) => parts.some((part) => PARTS[part]?.includes(name)));
const worldsOf = (part) => (parts.includes(part) ? names.filter((name) => PARTS[part].includes(name)) : []);
// Reject any explicitly requested part whose required worlds were excluded by WORLDS (zero silent omission).
if (onlyList) {
	for (const part of onlyList) {
		if (PARTS[part] && worldsOf(part).length === 0) {
			console.error(
				`ONLY includes ${part} which requires worlds [${PARTS[part].join(', ')}], none of which are in WORLDS=[${asked.join(', ')}].`,
			);
			process.exit(2);
		}
	}
}
/** What each part reported. A part that was asked for and reported nothing has failed. */
const restrictedWorlds = asked.length < WORLDS.length;
const reports = Object.fromEntries(parts.filter((part) => !PARTS[part] || worldsOf(part).length).map((part) => [part, 0]));
if (!Object.keys(reports).length) throw new Error('Nothing was asked for.');
const omittedParts = Object.keys(PARTS).filter((part) => !(part in reports));
const report = (part) => {
	if (part in reports) reports[part]++;
};
let problemGen = null;
if (names.length > 0) {
	try {
		problemGen = await generatorOf(join(here, 'problem.ts'));
	} catch (error) {
		if (!planOnly) throw error;
	}
}
const readiness = hostReadiness();
const diagnosticReasons = [];
if (onlyList) diagnosticReasons.push(`partial ONLY=${onlyList.join(',')}`);
if (restrictedWorlds) diagnosticReasons.push(`restricted WORLDS=${asked.join(',')}`);
if (keep) diagnosticReasons.push('unverified KEEP artifact directory');
if (process.env.KINDS) diagnosticReasons.push(`restricted KINDS=${process.env.KINDS}`);
if (GROUPS) diagnosticReasons.push(`override GROUPS=${GROUPS}`);
for (const envName of ['RAYS', 'SITES', 'EDITS', 'CELLS', 'ROOTS', 'BLOCKS']) {
	if (process.env[envName] !== undefined) {
		diagnosticReasons.push(`override ${envName}=${process.env[envName]}`);
	}
}
if (noLock) diagnosticReasons.push('gpu-timing lock bypassed (--no-lock / NO_LOCK=1)');
if (!readiness.ready) diagnosticReasons.push(`host not ready: ${readiness.reasons.join(', ')}`);
const partialRun = Boolean(onlyList || restrictedWorlds);
const evidenceTier = diagnosticReasons.length === 0 ? 'standard' : 'diagnostic';
const problemProvenance = (name) => ({
	problem: `gpu-photons/${name}`,
	algorithm: 'planned-world/1',
	precision: 'float64',
	sampling: { world: name, groups: GROUPS ?? null },
	generator: problemGen,
});

if (planOnly) {
	const check = preflightResources(store, { workloadClass: 'gpu-timing', requireQuietHost: false });
	console.log(`gpu-photons dry-run plan · parts: ${Object.keys(reports).join(', ')} · worlds: ${names.join(', ') || 'none'} · tier: ${evidenceTier}`);
	if (omittedParts.length > 0) console.log(`  omitted parts   : ${omittedParts.join(', ')}`);
	if (diagnosticReasons.length > 0) console.log(`  diagnostic      : ${diagnosticReasons.join('; ')}`);
	for (const name of names) {
		if (!problemGen) {
			console.log(`  world ${name.padEnd(10)} : preflight blocked (dependencies missing — run npm ci)`);
			continue;
		}
		const files = [`${name}.json`, `${name}.bin`];
		const key = sha256(
			stableJson({ semantics: QEI_SEMANTICS, files: [...files].sort(), ...problemProvenance(name) }),
		);
		const hit = !keep && !noCache && existsSync(join(store, 'artifacts', key, 'provenance.json'));
		console.log(`  world ${name.padEnd(10)} : ${keep ? `KEEP (${keep}, unverified)` : hit ? 'CACHE HIT' : 'miss (will build)'} [${key.slice(0, 12)}]`);
	}
	console.log(`  gpu-timing lock : ${check.ok ? 'free' : check.blockers.join('; ')}`);
	console.log(`  host readiness  : ${readiness.ready ? 'ready' : readiness.reasons.join(', ')}`);
	process.exit(0);
}

let releaseLock = null;
if (!noLock) {
	releaseLock = acquireLease(store, {
		workloadClass: 'gpu-timing',
		owner: process.env.QEI_OWNER ?? 'gpu-photons',
		label: `gpu-photons ${onlyList ? onlyList.join(',') : 'all'} (${names.join(',') || 'none'})`,
		worktree: repo,
	});
	process.on('exit', () => releaseLock?.());
}

const folder = keep ?? mkdtempSync(join(tmpdir(), 'g4-photons-'));
mkdirSync(folder, { recursive: true });
const problemCache = {};
let failed = false;
try {
	const started = performance.now();
	const runProblem = (targetDir, name) =>
		run(
			process.execPath,
			[join(repo, 'node_modules/vite-node/vite-node.mjs'), '--config', 'vitest.config.ts', join(here, 'problem.ts'), targetDir, name],
			{ cwd: editor, maxBuffer: 2 ** 26 },
		).catch(({ stderr }) => {
			const at = Math.max(0, stderr.search(/^\w*Error/m));
			throw new Error(`${name}: ${stderr.slice(at, at + 2500)}`);
		});
	await Promise.all(
		names.map(async (name) => {
			if (keep) {
				if (!existsSync(join(folder, `${name}.bin`))) await runProblem(folder, name);
				problemCache[name] = { reused: true, mode: 'keep' };
				return;
			}
			if (noCache) {
				await runProblem(folder, name);
				problemCache[name] = { reused: false, mode: 'no-cache' };
				return;
			}
			const files = [`${name}.json`, `${name}.bin`];
			const art = await cachedArtifact(store, problemProvenance(name), files, (stage) =>
				runProblem(stage, name),
			);
			for (const file of files) copyFileSync(art.files[file], join(folder, file));
			problemCache[name] = { reused: art.reused, key: art.key.slice(0, 12), generationMs: art.meta.generationMs };
		}),
	);
	const problemMs = Math.round(performance.now() - started);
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
	try {
		const page = await browser.newPage();
		if (GROUPS) await page.addInitScript(fewGroups, GROUPS);
		page.on('pageerror', (error) => console.error(String(error).slice(0, 1500)));
		page.on('console', (message) => {
			if (message.type() !== 'debug') console.error(message.text().slice(0, 3000));
		});
		await page.route('**/photons/*.{json,bin}', (route) =>
			route.fulfill({ path: join(folder, route.request().url().split('/').pop()) }),
		);
		await page.goto(`${server.resolvedUrls.local[0]}${relative(editor, here).replaceAll('\\', '/')}/page.html`);
		await page.waitForFunction(() => window.compare, null, { timeout: 120_000 });
		for (const name of parts.includes('rays') ? [...worldsOf('rays'), 'panes', 'dark-panes'] : []) {
			const result = await page.evaluate(([world, rays]) => window.patchRays(world, rays), [name, Number(process.env.RAYS ?? (['gallery', 'misty'].includes(name) ? 32 : 256))]);
			if (process.env.VERBOSE) console.log(JSON.stringify(result, null, 1));
			for (const [kind, limit] of Object.entries(RAYS)) {
				report('rays');
				const { rays, apart, sure, kinds, gpuMs, cpuMs, distance, tint, dimmed, faintest, share } = result[kind];
				const pass = rays > 0 && apart <= limit.apart * rays && sure <= limit.sure * rays && distance <= limit.distance && tint <= limit.tint && (!name.endsWith('panes') || kind === 'shadows' || dimmed > 0) && share <= FAINT.share && (name !== 'dark-panes' || kind === 'shadows' || faintest < FAINT.under);
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} ${kind}  rays ${rays}  apart ${apart}  sure ${sure}  distance ${distance.toExponential(1)}  tint ${tint.toExponential(1)} of ${dimmed}, ${share.toExponential(1)} of what was left, least ${faintest.toExponential(1)}  ${JSON.stringify(kinds)}  GPU ${Math.round(gpuMs)} ms, CPU ${Math.round(cpuMs)} ms`);
			}
			if (result.refused.length) {
				failed = true;
				console.log(`FAIL  ${name} rays refused ${JSON.stringify(result.refused)}`);
			}
		}
		// What the device proves of an exchange holds against elimination in 64 bits, far and dark rows too.
		if (parts.includes('certify')) {
			// The second asks for more than 32 bits can show: what is then not settled is still bounded.
			for (const tolerance of [1e-3, 1e-7]) for (const { name, solved } of await page.evaluate((asked) => window.certified(asked), tolerance)) {
				report('certify');
				const lossless = name === 'loses nothing';
				// Elimination is good to about this share of the greatest light.
				const slip = 1e-9;
				const pass = lossless ? solved === null : solved !== null && solved.error <= solved.bound + slip * solved.peak && (!solved.settled || (solved.bound <= tolerance * Math.max(solved.peak, 1e-30) * (1 + 1e-3) && solved.remoteError <= tolerance * solved.peak && solved.worstRow <= 1.001));
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  certified to ${tolerance}, ${name}  ${JSON.stringify(solved, (_, value) => (typeof value === 'number' ? Number(value.toPrecision(4)) : value))}`);
			}
		}
		// Links that the device balanced are as near to the balance in 64 bits as it says, by every row and colour.
		if (parts.includes('balance')) {
			for (const { name, host, hostRows, solved, ...sum } of await page.evaluate(() => window.balancedRight())) {
				report('balance');
				const placed = host.every((rows, c) => rows === hostRows[c]);
				const pass = placed && sum.overHost <= 1 && sum.overBalance <= 1 && sum.overReference <= 1 && sum.worstRoom > 0 && solved?.settled && solved.peak > 0 && solved.error <= solved.bound + 1e-12 * solved.peak;
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  balanced, ${name}  ${JSON.stringify({ hostRows, ...sum, solved }, (_, value) => (typeof value === 'number' ? Number(value.toPrecision(4)) : value))}`);
			}
		}
		// Parts that an edit leaves alone keep what they give, and come to what an assembly afresh does.
		if (parts.includes('retain')) {
			for (const { name, assembled, solved, changed, differ, apart, bound, links } of await page.evaluate(() => window.retained())) {
				report('retain');
				const pass = solved === changed && differ === 0 && links > 0 && apart <= bound;
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  links kept, ${name}  ${JSON.stringify({ assembled, solved, differ, apart, bound, links })}`);
			}
		}
		for (const name of worldsOf('display')) {
			const { results, capacity } = await page.evaluate(([world, sites, parts, edits]) => window.displayFollowed(world, sites, parts, edits), [name, Number(process.env.SITES ?? 160), name === 'samples', process.env.EDITS && Number(process.env.EDITS)]);
			for (const { name: edit, refused, ...sum } of results) {
				report('display');
				const pass = !refused.length && sum.rays > 0 && sum.differ === 0 && sum.gathersDiffer === 0 && sum.hostDiffers <= DISPLAY.hostRays * sum.rays && sum.productApart <= DISPLAY.product && sum.hostApart <= DISPLAY.host && sum.partsApart <= DISPLAY.parts && sum.lastDrop === (edit.includes('had to go') ? 'made-room' : sum.dropped ? 'optical-budget' : null) && exchangeSame(name, sum.exchange) && (!edit.startsWith('more places') || (sum.stopped > 0 && sum.cast < sum.rays));
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} display, ${edit}  ${refused.length ? `refused ${JSON.stringify(refused)}  ` : ''}${JSON.stringify(sum)}`);
			}
			console.log(`      ${JSON.stringify(capacity)}`);
		}
		for (const name of worldsOf('gather')) {
			const result = await page.evaluate(([world, cells]) => window.gathered(world, cells), [name, Number(process.env.CELLS ?? 3000)]);
			if (process.env.VERBOSE) console.log(JSON.stringify(result, null, 1));
			for (const [id, { cells, apart, returned, samples, cpu, gpu, squares, moved, shown, glossy }] of Object.entries(result.kinds ?? {})) {
				report('gather');
				const pass = apart / cells <= GATHER.apart && returned === 0 && shown <= GATHER.shown * cpu && glossy.off <= GATHER.glossy && Math.abs(gpu - cpu) <= LIMITS.light * cpu + 3 * Math.sqrt(squares);
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} gathered ${id.slice(-24)}  cells ${cells}  apart ${((100 * apart) / cells).toFixed(3)} %  returned ${returned}  samples ${samples}  light ${cpu.toPrecision(5)} → ${gpu.toPrecision(5)}, moved ${((100 * moved) / cpu).toFixed(3)} %  shown ${shown.toExponential(1)}  glossy power ${glossy.power.toPrecision(4)} off ${glossy.off.toExponential(1)}`);
			}
			failed ||= !result.kinds;
			console.log(JSON.stringify({ name, gpuMs: Math.round(result.gpuMs), cpuMs: Math.round(result.cpuMs), cells: result.cells, ...result.status }));
		}
		// The integral's cells are computed beside the GPU, which has to leave them and only them alone.
		for (const name of worldsOf('gather-owned')) {
			for (const { edit, ...sum } of await page.evaluate(([world, cells]) => window.gatherOwned(world, cells), [name, Number(process.env.CELLS ?? 6000)])) {
				report('gather-owned');
				const pass = sum.ownedCells > 0 && sum.ownedLit > 0 && sum.worst <= OWNED && sum.othersApart === 0 && sum.apart === 0 && sum.sameNotes && sum.refused === 0;
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} gather beside the integral, ${edit}  ${JSON.stringify(sum)}`);
			}
		}
		// Points fall by area on triangles of unlike and of like size; the control shows that the check can fail.
		if (parts.includes('points'))
			for (const { name, share, place } of await page.evaluate(() => window.samplePoints())) {
				report('points');
				const even = share <= 2e-3 && place <= 5e-3;
				const pass = name === 'legacy' ? !even : even;
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  points ${name}  share off ${share.toExponential(2)}  mean place off ${place.toExponential(2)}`);
			}
		// Blocks that come back to the CPU: each cell once, however much the planes already hold.
		for (const samples of parts.includes('gather-fallback') ? [16, 128] : []) {
			for (const { edit, kind, sources, ...sum } of await page.evaluate(([n, only]) => window.gatherFallback(n, only), [samples, process.env.KINDS])) {
				report('gather-fallback');
				// Light that came back is the CPU's to the bit but for the order of its sums; what stayed is in 32 bits.
				const near = sum.mixed ? 1e-12 : 0.02;
				const pass = sum.brought && sum.mixed === !['whole', 'unread'].includes(kind) && sum.failures === ({ unread: 1, stopped: 3 }[kind] ?? 0) && (kind !== 'late' || (sum.late.pending > 0 && sum.late.done === sum.late.asked)) && (edit === 'cold' || sum.taken > 0) && (sum.mixed ? sum.told && sum.moments === 0 : sum.moments > 0) && sources.every((own) => own.density <= near && own.flux <= near && own.counts <= near && own.totals <= near && own.batches <= near && own.shown <= near && own.power <= near && own.covariance <= (sum.mixed ? 1e-9 : near));
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  gather fallback, ${samples} samples, ${edit}, ${kind}  ${JSON.stringify({ ...sum, sources })}`);
			}
		}
		if (parts.includes('gather-fallback') && !process.env.KINDS)
			for (const { when, ...sum } of await page.evaluate(() => window.gatherFaulted(16))) {
				const pass = !sum.brought && sum.away && sum.failed && !sum.notes && sum.reads === 0 && sum.readable === 0;
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  gather fallback, a fault ${when}  ${JSON.stringify(sum)}`);
			}
		if (parts.includes('gather-fallback') && !process.env.KINDS)
			for (const { fault, ...sum } of await page.evaluate(() => window.gatherReplaced(16))) {
				// Sound light of two devices is added up once; after a fault of the first nothing makes it whole.
				const [partial, silent, ...later] = sum.tries;
				const pass =
					sum.sources > 1 && sum.reads === 1 && sum.whole && !partial && !silent && sum.away === fault && sum.same === !fault && sum.readable === (fault ? 0 : sum.sources) && later.every((brought) => brought === !fault);
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  gather fallback, other planes after ${fault ? 'a fault' : 'a missed copy'}  ${JSON.stringify(sum)}`);
			}
		for (const name of worldsOf('gather-repair')) {
			const edits = await page.evaluate(([world, cells]) => window.gatherRepaired(world, cells), [name, Number(process.env.CELLS ?? 6000)]);
			for (const { edit, ...sum } of edits) {
				report('gather-repair');
				const pass = sum.apart === 0 && sum.lit > 0 && sum.sameNotes && sum.refused === 0;
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} gather repaired, ${edit}  ${JSON.stringify(sum)}`);
			}
			// Some must be taken over after each move, and nothing where all light may have changed.
			const taken = (edit) => edits.find((own) => own.edit === edit).taken / edits.find((own) => own.edit === edit).cells;
			for (const { name: fault, asWanted, ...sum } of await page.evaluate(([world, cells]) => window.gatherAfterFaults(world, cells), [name, Number(process.env.CELLS ?? 6000)])) {
				const pass = asWanted && sum.apart === 0 && sum.lit > 0 && sum.sameNotes && sum.refused === 0;
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} gather after a fault, ${fault}  ${JSON.stringify(sum)}`);
			}
			failed ||= taken('nothing changed') !== 1 || !(taken('a bench moved') > 0 && taken('a bench moved') < 1) || taken('a sheet moved') > 0 || taken('other draws') > 0 || taken('moved out of the World') > 0;
		}
		// Seventeen sheets were one more than a record held; 130 are more than any holds.
		for (const count of parts.includes('sheets') || parts.includes('gather') ? [16, 17, 40, 130] : []) {
			const { watched, unwatched, incomplete, worst, fallback, asked, refused } = await page.evaluate((n) => window.manySheets(n), count);
			report('sheets');
			const most = Math.min(count, 128);
			const pass = !refused && fallback === Math.floor(asked / 2) && asked > 0 && watched === most && unwatched === count - most && incomplete === count - most && worst <= SHEETS;
			failed ||= !pass;
			console.log(`${pass ? 'pass' : 'FAIL'}  ${count} sheets  evidence for ${watched}, unresolved ${unwatched}, reported ${incomplete}  worst off ${worst.toExponential(1)}  blocks on the CPU ${fallback} of ${asked}${refused ? `  refused ${refused}` : ''}`);
		}
		if (parts.includes('resident')) {
			const { expected, totals } = await page.evaluate(() => window.domainOfDimCells());
			const pass = totals.length > 0 && totals.every((total) => total === expected);
			failed ||= !pass;
			console.log(`${pass ? 'pass' : 'FAIL'}  a domain of dim cells holds ${[...new Set(totals)].join(', ')} of ${expected} W`);
		}
		for (const name of worldsOf('light')) {
			const { refused, worst, edits, faults, ...sum } = await page.evaluate(([world, roots]) => window.lit(world, roots), [name, Number(process.env.ROOTS ?? 1024)]);
			if (refused) {
				failed = true;
				console.log(`FAIL  ${name} light on the GPU refused: ${refused}`);
				continue;
			}
			for (const [part, off] of Object.entries(worst)) {
				report('light');
				const pass = off <= (LIGHT[part] ?? LIGHT.other);
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} light on the GPU, ${part}  off ${off.toExponential(1)}`);
			}
			failed ||= sum.checks > 0;
			console.log(`      ${JSON.stringify(sum)}`);
			for (const { edit, differ, ...own } of edits) {
				const anew = own.work.field + own.work.moments;
				// What did not change takes no work, and an edit takes less than all.
				const evicted = edit !== 'evicted' || (own.evictions > 0 && own.left === 0 && own.leftAtLast === 0 && own.work.kept === 0);
				const pass = differ === 0 && evicted && (['nothing changed', 'undone', 'let go of by everybody'].includes(edit) ? anew + own.work.written + own.work.noise === 0 : edit !== 'light on a cell' || (anew > 0 && anew < sum.work.field + sum.work.moments));
				report('light');
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} light kept, ${edit}  ${JSON.stringify({ differ, ...own })}`);
			}
			for (const { when, sound, ...own } of faults) {
				// A solve goes on from sound light, and after a fault neither its rows nor its room are left.
				const pass = sound.kept > 0 && sound.written === 0 && own.bytes === 0 && own.kept === 0 && own.differ === 0 && own.refused === (when === 'while it was solved' ? 'gathered-failed' : null);
				report('light');
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} light kept, a fault ${when}  ${JSON.stringify({ sound, ...own })}`);
			}
			if (name !== 'samples') continue;
			for (const { edit, refused, differ, ...own } of await page.evaluate(([world, roots]) => window.litEdited(world, roots), [name, Number(process.env.ROOTS ?? 1024)])) {
				const pass = !refused && differ === 0;
				report('light');
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} light kept from World to World, ${edit}  ${JSON.stringify({ refused, differ, ...own })}`);
			}
		}
		if (parts.includes('pilots')) {
			const { sameInEveryOrder, cases } = await page.evaluate(() => window.pilotDecisions());
			failed ||= !sameInEveryOrder;
			console.log(`${sameInEveryOrder ? 'pass' : 'FAIL'}  made-up pilots add up alike in every order`);
			for (const { name, ess, uncertain, agrees } of cases) {
				failed ||= !agrees;
				console.log(`${agrees ? 'pass' : 'FAIL'}  made-up pilots, ${name}  ESS ${ess.map((value) => value.toPrecision(9)).join(' and ')}${uncertain ? ', asked of the rows' : ''}`);
			}
		}
		for (const name of worldsOf('pilots').filter((name) => name === 'samples')) {
			const edits = await page.evaluate((world) => window.keptPilots(world), name);
			for (const { edit, apart, ...sum } of edits) {
				failed ||= apart.length > 0;
				console.log(`${apart.length ? 'FAIL' : 'pass'}  ${name} pilots kept, ${edit}  ${JSON.stringify(sum)}${apart.length ? ` apart in ${apart.join(', ')}` : ''}`);
			}
			const whole = edits.some(({ edit, keptRays, rays }) => edit.endsWith('undone') && keptRays > 0 && keptRays === rays) && edits.some(({ keptRays, rays }) => keptRays > 0 && keptRays < rays);
			failed ||= !whole;
			console.log(`${whole ? 'pass' : 'FAIL'}  ${name} pilots kept in part after an edit, and all of them once it was undone`);
		}
		for (const name of worldsOf('pilots')) {
			const { refused, worst = {}, traced = {}, missing = [], ...sum } = await page.evaluate(([world, roots]) => window.pilots(world, roots), [name, Number(process.env.ROOTS ?? 4096)]);
			if (refused) {
				failed = true;
				console.log(`FAIL  ${name} pilots refused: ${refused}`);
				continue;
			}
			for (const [part, off] of Object.entries(worst)) {
				report('pilots');
				const pass = off <= (part === 'region variances' ? PILOTS.variances : PILOTS.sums);
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} pilots, ${part}  off ${off.toExponential(1)}`);
			}
			for (const [id, { cpu, gpu, moved }] of Object.entries(traced)) {
				const pass = moved <= PILOTS.moved * cpu;
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} pilots of ${id.slice(-24)}  light ${cpu.toPrecision(5)} → ${gpu.toPrecision(5)}, moved ${((100 * moved) / cpu).toFixed(3)} %`);
			}
			const whole = sum.missed === 0 && sum.onlyOne === 0 && sum.lit > 0 && sum.nodes > 0 && Object.keys(traced).length > 0;
			failed ||= !whole;
			console.log(`${whole ? 'pass' : 'FAIL'}  ${name} pilots  ${JSON.stringify(sum)} ${missing.join('; ')}`);
		}
		for (const name of worldsOf('resident')) {
			const roots = Number(process.env.ROOTS ?? RESIDENT_ROOTS[name] ?? 1024);
			const result = await page.evaluate(([world, roots]) => window.resident(world, roots), [name, roots]);
			if (process.env.VERBOSE) console.log(JSON.stringify(result, null, 1));
			const limit = RESIDENT[name];
			const near = ({ moved, total }) => moved <= limit.moved && total <= limit.total;
			for (const [id, sum] of Object.entries(result.sources ?? {})) {
				if (sum.declined) {
					console.log(`      ${name} resident ${sum.kind} ${id.slice(-24)} declined`);
					continue;
				}
				report('resident');
				// Counted by the kernel as the CPU counts them; from notes never more, where paths are the same.
				const counts = sum.scored?.apart <= APART[name] && (roots > 65536 || sum.scoredOfNotes?.apart <= APART[name]);
				// When the goals are known changes no count, and what is handed on of a root is what the kernel saw of it.
				const support = sum.scoredInTwo === 0 && sum.keptForLater?.loss === null && sum.keptForLater.baseLoss === null && sum.keptForLater.apart === 0 && sum.byRoot?.apart <= 2 * APART[name] * sum.byRoot?.lit && sum.single?.replayApart === 0 && sum.single.replayed >= sum.single.overflowing - sum.single.kernelApart;
				const pass = !sum.refused && counts && support && sum.undecided <= UNDECIDED * sum.roots && near(sum.light) && near(sum.glossy.power) && near(sum.glossy.moments) && near(sum.glossy.bands) && sum.glossy.withheld.every((reason) => reason === null) && sum.ledger <= APART[name] && sum.split === 0 && sum.splitCounts.length === 0;
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} resident ${sum.kind} ${id.slice(-24)}  ${JSON.stringify(sum, (_, value) => (typeof value === 'number' && !Number.isInteger(value) ? Number(value.toPrecision(3)) : value))}`);
			}
			const accepted = new Set(Object.values(result.sources ?? {}).filter((sum) => !sum.declined).map((sum) => sum.kind));
			const without = ACCEPTED[name].filter((kind) => !accepted.has(kind));
			if (without.length) {
				failed = true;
				console.log(`FAIL  ${name} resident takes no ${without.join(', ')}`);
			}
			console.log(JSON.stringify({ name, refused: result.refused, leaves: result.leaves, ...result.status }));
		}
		for (const name of worldsOf('launch'))
			for (const { sourceId, kind, exact, roots, gpu, cpu } of await page.evaluate((world) => window.launched(world), name)) {
				const off = (a, share, error = 0) => (a.share - share) / Math.hypot(a.error, error);
				const errors = [off(gpu, cpu.share, cpu.error), ...(exact === null ? [] : [off(gpu, exact), off(cpu, exact)])];
				report('launch');
				const pass = gpu.share > 0 && gpu.error < 0.03 * gpu.share && errors.every((error) => Math.abs(error) <= 4);
				failed ||= !pass;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} into the panes, ${kind} ${sourceId.slice(-24)}  roots ${roots}  share GPU ${gpu.share.toExponential(3)} ± ${gpu.error.toExponential(1)}, CPU ${cpu.share.toExponential(3)}, exact ${exact?.toExponential(3) ?? '-'}  off by ${errors.map((e) => e.toFixed(1)).join(', ')} s.e.`);
			}
		for (const name of worldsOf('replay')) {
			// Repair takes away single paths: these have no limit but nothing.
			const result = await page.evaluate(([world, blocks]) => window.replayed(world, blocks), [name, Number(process.env.BLOCKS ?? 64)]);
			for (const [how, { roots, differ, named, changed, missed, examples }] of Object.entries(result)) {
				report('replay');
				const wrong = differ ? Object.values(differ).reduce((a, b) => a + b, 0) : missed;
				failed ||= !(roots > 0) || wrong > 0;
				console.log(`${wrong ? 'FAIL' : 'pass'}  ${name} again, ${how}  roots ${roots}  ${differ ? `differ ${wrong} ${JSON.stringify(differ)}` : `named ${named}  changed ${changed}  changed without a name ${missed}`}`);
				if (wrong) console.log(JSON.stringify(examples).slice(0, Number(process.env.SHOW ?? 1500)));
			}
		}
		for (const name of worldsOf('repair')) {
			let kept = 0;
			for (const { edit, example, ...sum } of await page.evaluate((world) => window.repaired(world), name)) {
				report('repair');
				const pass = sum.blocks > 0 && sum.apart === 0;
				failed ||= !pass;
				kept += sum.kept;
				console.log(`${pass ? 'pass' : 'FAIL'}  ${name} repaired, ${edit}  ${JSON.stringify(sum)}${example ? ` in ${example}` : ''}`);
			}
			// A repair that repairs nothing would be exact too.
			failed ||= !kept;
		}
		for (const name of worldsOf('resident-repair')) {
			const edits = await page.evaluate(([world, roots]) => window.repairedResident(world, roots), [name, Number(process.env.ROOTS ?? PREFIX)]);
			for (const { edit, apart, ...sum } of edits) {
				report('resident-repair');
				if (sum.support.apart > 0) apart.push(`${sum.support.apart} lit roots`);
				failed ||= apart.length > 0;
				console.log(`${apart.length ? 'FAIL' : 'pass'}  ${name} resident repaired, ${edit}  ${JSON.stringify(sum)}${apart.length ? ` apart in ${apart.join('; ')}` : ''}`);
			}
			const some = (of) => edits.some(of);
			failed ||= !some(({ repaired }) => repaired > 0) || !some(({ undone }) => undone > 0) || !some(({ leftMore }) => leftMore > 0);
			// Light that an edit leaves alone stays in the buffers that it was in.
			failed ||= !some(({ pages, backing }) => pages.kept > pages.replaced && pages.replaced > 0 && backing.same > 0) || some(({ backing }) => backing.other > 0);
		}
		// An edit gives up the solve before it at any moment.
		for (const name of worldsOf('resident-repair')) {
			const { apart, ...sum } = await page.evaluate(([world, roots]) => window.givenUpResident(world, roots), [name, 512]);
			report('resident-repair');
			const wrong = apart.length > 0 || sum.ends < 10 || sum.repaired === 0 || sum.left.gpu > 0;
			failed ||= wrong;
			console.log(`${wrong ? 'FAIL' : 'pass'}  ${name} repairs given up  ${JSON.stringify(sum)}${apart.length ? ` used what was gone at ${apart.join('; ')}` : ''}`);
		}
		// The same edits with the sources reordered, one of them aimed anew, and every Undo after eviction.
		for (const name of worldsOf('resident-repair')) {
			const edits = await page.evaluate(([world, roots]) => window.repairedResident(world, roots, true), [name, Number(process.env.ROOTS ?? PREFIX)]);
			for (const { edit, apart, ...sum } of edits) {
				report('resident-repair');
				if (sum.support.apart > 0) apart.push(`${sum.support.apart} lit roots`);
				failed ||= apart.length > 0;
				console.log(`${apart.length ? 'FAIL' : 'pass'}  ${name} shaken, ${edit}  ${JSON.stringify(sum)}${apart.length ? ` apart in ${apart.join('; ')}` : ''}`);
			}
			failed ||= !edits.some(({ evictions }) => evictions > 0) || !edits.some(({ repaired }) => repaired > 0);
		}
		for (const name of worldsOf('compare')) {
			const result = await page.evaluate(([world, blocks]) => window.compare(world, blocks), [
				name,
				Number(process.env.BLOCKS ?? BLOCKS[name]),
			]);
			if (process.env.VERBOSE) console.log(JSON.stringify(result, null, 1));
			if (!result.bySource) {
				failed = true;
				console.log(`FAIL  ${name}: ${result.refused}`);
				continue;
			}
			for (const [id, { kind, roots, returned, reasons, balance, light }] of Object.entries(result.bySource)) {
				report('compare');
				const apart = Object.values(reasons).reduce((a, b) => a + b, 0) / roots;
				const shift = light.cpu ? light.apart / light.cpu : light.gpu ? 1 : 0;
				const pass =
					roots > 0 &&
					apart <= APART[name] &&
					returned / roots <= LIMITS.returned &&
					Math.abs(balance) <= LIMITS.balance &&
					shift <= LIMITS.moved &&
					Math.abs(light.gpu - light.cpu) <= LIMITS.light * light.cpu + 3 * Math.sqrt(light.squares);
				failed ||= !pass;
				console.log(
					`${pass ? 'pass' : 'FAIL'}  ${name} ${kind} ${id.slice(-24)}  roots ${roots}  apart ${(100 * apart).toFixed(3)} % ${JSON.stringify(reasons)}  returned ${returned}  balance ${balance.toExponential(1)}  light ${light.cpu.toPrecision(4)} → ${light.gpu.toPrecision(4)}, moved ${(100 * shift).toFixed(3)} %`,
				);
			}
			const { gpuMs, cpuMs, status } = result;
			console.log(JSON.stringify({ name, gpuMs: Math.round(gpuMs), cpuMs: Math.round(cpuMs), ...status }));
		}
	} finally {
		await browser.close();
		await server.close();
	}
	const requiredFullParts = !partialRun || evidenceTier === 'standard' ? Object.keys(PARTS) : Object.keys(reports);
	for (const part of requiredFullParts) {
		if (!(part in reports) || !reports[part]) {
			failed = true;
			console.log(`FAIL  ${part} ${!(part in reports) ? 'omitted from full run' : 'compared nothing'}`);
		}
	}
	console.log(
		JSON.stringify({
			evidenceTier,
			diagnosticReasons,
			partial: partialRun,
			selectedParts: Object.keys(reports),
			selectedWorlds: asked,
			omittedParts,
			lockBypassed: noLock,
			reports,
			problemCache,
			problemMs,
			all: Math.round(performance.now() - started),
		}),
	);
} finally {
	releaseLock?.();
	if (!keep) rmSync(folder, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
