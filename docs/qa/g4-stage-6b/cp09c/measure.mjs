/**
 * G4 CP09C: the production solve on the mounted page, read and not changed.
 *
 * The only thing added to the sources as Vite serves them is timestamps. A mark that no longer
 * finds its place fails the run. `ROOT` names another checkout, for the accepted control.
 *
 *   node tools/qualification/coord.mjs run --class=gpu-timing --owner=<who> --label=cp09c -- \
 *     node docs/qa/g4-stage-6b/cp09c/measure.mjs
 *
 *   WORLD=gallery|hall   STEPS=cold,move   LIMIT=<seconds a step>   ROOT=<checkout>
 *   ARM=<name in the record>   OUT=<folder>
 */
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const ROOT = resolve(process.env.ROOT ?? HERE);
const ED = join(ROOT, 'apps/editor');
const req = createRequire(join(HERE, 'apps/editor/package.json'));
const { createServer } = await import(pathToFileURL(req.resolve('vite')).href);
const { chromium } = req('playwright');
const { measureStep, observeDraws } = await import(
	pathToFileURL(
		join(
			HERE,
			'broad-research/constructive-optics/g4-transport-experiments/live-timeline/timeline-clocks.mjs',
		),
	).href
);

const WORLD = process.env.WORLD ?? 'gallery';
const ARM = process.env.ARM ?? 'production';
const STEPS = (process.env.STEPS ?? 'cold').split(',').filter(Boolean);
const LIMIT_S = Number(process.env.LIMIT ?? 180);
const OUT = process.env.OUT ?? join(tmpdir(), 'g4-cp09c');
mkdirSync(OUT, { recursive: true });

const PROBE_POINTS = {
	gallery: [
		['gallery:centre-floor-orb', [6.9, 0.02, 5.9]],
		['gallery:centre-floor-south', [7.0, 0.02, 8.0]],
		['gallery:matte-artwork', [7.5, 0.04, 3.35]],
		['gallery:glass-orb-plinth', [6.2, 1.0, 4.35]],
		['gallery:west-floor-mirror', [2.9, 0.02, 3.6]],
	],
	hall: [
		['hall:nave-floor-centre', [12.0, 0.02, 10.0]],
		['hall:nave-floor-orb', [12.0, 0.02, 8.0]],
		['hall:nave-floor-south', [12.0, 0.02, 13.0]],
		['hall:north-wall-mid', [12.0, 2.0, 0.3]],
		['hall:east-aisle-floor', [16.5, 0.02, 10.0]],
	],
}[WORLD].map(([id, position]) => ({ id, position }));

const MARK = `const __mark = (name: string, meta?: unknown) => {
	((globalThis as any).__marks ??= []).push({ t: performance.timeOrigin + performance.now(), name, meta });
};
`;

/** [file, what is looked for, the mark, whether the control has it] */
const MARKS = [
	['g4/ws6-caustic-continuation.ts', "timings['gather-finish'] =", 'gathered', true],
	['g4/ws6-caustic-continuation.ts', "labels.add('ws6-base');", 'base-committed', false],
	['g4/ws6-caustic-continuation.ts', 'if (!committed || !deferred || released', 'extend-asked', false],
	['g4/ws6-caustic-continuation.ts', "labels.add('ws6-base-extended');", 'extended', false],
	['optics/scene-host.ts', 'emit(context, counted({ reply: null, base:', 'base-sent', false],
	[
		'optics/scene-host.ts',
		'async function causticMilestoneProduct(context: BoundedProductContext): Promise<void> {',
		'step-arrived',
		true,
	],
	['optics/scene-host.ts', 'const refused = await tracing;', 'plan-ready', false],
	[
		'optics/scene-host.ts',
		'emit(context, counted({ reply }) satisfies CausticAllocateOutput, true);',
		'plan-done',
		true,
	],
];
const placed = new Set();

/** Faults made on purpose, by name: [file, what is replaced, by what]. Each must find its place. */
const FAULTS = {
	// The plan is answered long after the base could be shown.
	'late-plan': [
		'optics/scene-host.ts',
		'const refused = await tracing;',
		'const refused = await tracing; await new Promise((done) => setTimeout(done, 20_000));',
	],
	// No base can be committed to.
	'refuse-base': [
		'g4/ws6-caustic-continuation.ts',
		'if (!own.ok)',
		'if (own)',
	],
	// The base is shown, and nothing may be appended to it.
	'refuse-extension': [
		'g4/ws6-caustic-continuation.ts',
		'if (!staying) return refuse(',
		'if (staying) return refuse(',
	],
	// No room to count the base's roots.
	'no-room': [
		'g4/ws6-caustic-continuation.ts',
		"if (!admitNumericBuffer(scratchOf, scratch, 'g4-scored-roots'))\n\t\t\t\t\t\t\t\t\treturn",
		'if (scratchOf)\n\t\t\t\t\t\t\t\t\treturn',
	],
	// Of the control: nothing is traced ahead of its turn, which is all that the base route's order does.
	'no-ahead': [
		'g4/ws6-caustic-continuation.ts',
		'if (next && !relightMode) traceAhead(',
		'if (next && !next) traceAhead(',
	],
	// The same of the control, whose plan has another name.
	'cpu-extension-control': [
		'g4/ws6-caustic-continuation.ts',
		'isUniformPrefix(ranges, plan.replicateCount) &&\n',
		'isUniformPrefix(ranges, plan.replicateCount) && !(stepInput.step === 1 && at === 0) &&\n',
	],
	// The GPU fails the first source of the extension, whose roots then go to the CPU.
	'cpu-extension': [
		'g4/ws6-caustic-continuation.ts',
		'isUniformPrefix(ranges, walked.replicateCount) &&\n',
		'isUniformPrefix(ranges, walked.replicateCount) && !(stepInput.step === 1 && at === 0) &&\n',
	],
};
const FAULT = process.env.FAULT;
if (FAULT && !FAULTS[FAULT]) throw new Error(`no fault ${FAULT}`);

const marks = {
	name: 'cp09c-marks',
	enforce: 'pre',
	transform(code, rawId) {
		const id = rawId.split('?')[0];
		const here = MARKS.filter(([file]) => id.endsWith(`/src/lib/render/${file}`));
		let out = code;
		if (id.endsWith('/src/lib/render/transport/stage.ts')) return observeDraws(code);
		if (here.length === 0) return null;
		const fault = FAULT && FAULTS[FAULT];
		if (fault && id.endsWith(`/src/lib/render/${fault[0]}`)) {
			if (out.split(fault[1]).length !== 2) throw new Error(`fault "${FAULT}" found no place`);
			out = out.replace(fault[1], fault[2]);
			placed.add(`fault:${FAULT}`);
		}
		for (const [, needle, name, inControl] of here) {
			// The needle may begin a longer condition, so the mark goes before its line.
			const at = out.indexOf(needle);
			if (at < 0) {
				if (ROOT !== HERE && !inControl) continue;
				throw new Error(`mark "${name}" found no place`);
			}
			let line = out.lastIndexOf('\n', at) + 1;
			// Of a function, the mark is its first statement.
			if (name === 'step-arrived') line = out.indexOf('\n', at) + 1;
			if (name === 'base-sent') line = out.lastIndexOf('const sent =', at);
			out = `${out.slice(0, line)}__mark('${name}');\n${out.slice(line)}`;
			placed.add(name);
		}
		return { code: MARK + out, map: null };
	},
};

const server = await createServer({
	root: ED,
	configFile: join(ED, 'tests/e2e/g4-stage-6b/vite.config.ts'),
	plugins: [marks],
	server: { port: 0, host: '127.0.0.1', hmr: false, watch: null, fs: { strict: false } },
	logLevel: 'error',
});
await server.listen();
const url = `${server.resolvedUrls.local[0]}tests/e2e/g4-stage-6b/mounted.html?backend=webgpu`;
const browser = await chromium.launch({
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
const results = { world: WORLD, arm: ARM, steps: [], errors: [] };

try {
	const context = await browser.newContext({ viewport: { width: 1920, height: 600 } });
	const page = await context.newPage();
	page.on('console', (m) => {
		if (m.type() === 'error') results.errors.push(m.text().slice(0, 400));
	});
	page.on('pageerror', (e) => results.errors.push(String(e).slice(0, 400)));
	await page.goto(url, { waitUntil: 'domcontentloaded' });
	await page.waitForFunction(() => Boolean(window.g4Exhibition?.load), null, { timeout: 60000 });
	// The probes are read from the traced picture's own passes, which are kept only when asked.
	const keepPasses = () =>
		page.evaluate(() => window.__biskiqWorldQualification?.stage?.setPassCapture?.(true));

	const inWorker = async (expression) => {
		for (const worker of page.workers()) {
			if (!/scene\.worker/.test(worker.url())) continue;
			return worker.evaluate(expression).catch(() => null);
		}
		return null;
	};

	await page.evaluate(() => {
		const log = (window.__draws = []);
		let last = '';
		window.__read = () => {
			const v = window.__biskiqWorldQualification?.stage?.snapshot();
			if (!v?.g3) return null;
			const g = v.g3;
			const c = v.caustic ?? {};
			return {
				epoch: v.epochKey,
				canvasId: g.canvasId ?? null,
				shown: g.shown ?? false,
				version: g.caustic?.version ?? null,
				presented: g.presented ?? null,
				viewFailure: g.viewFailure ?? null,
				wrong: g.wrongEpochPresentations ?? 0,
				spp: g.shown ? (g.last?.spp ?? 0) : 0,
				finals: g.finals ?? 0,
				published: g.published ?? 0,
				generation: c.generationId ?? null,
				provisional: c.provisional ?? null,
				running: c.running ?? false,
				status: c.lastStatus ?? null,
				reason: c.lastReason ?? null,
				terminal: Boolean(c.lastReport?.terminal),
				labels: c.lastReport?.labels ?? null,
			};
		};
		const tick = () => {
			const now = window.__read();
			if (now) {
				const key = JSON.stringify(now);
				if (key !== last) {
					last = key;
					log.push({ t: performance.timeOrigin + performance.now(), ...now });
				}
			}
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
	const read = () =>
		page.evaluate(() => {
			const now = window.__read();
			return now && { t: performance.timeOrigin + performance.now(), ...now };
		});

	const probe = (pass) =>
		page.evaluate(
			async ({ points, pass }) => {
				const stage = window.__biskiqWorldQualification?.stage;
				const v = stage?.snapshot();
				const raw = await stage?.g3Readback?.(
					points.map((p) => ({ name: p.id, position: p.position })),
				);
				return {
					pass,
					generation: v?.caustic?.generationId ?? null,
					presented: v?.g3?.presented ?? null,
					spp: raw?.spp ?? null,
					probes: points.map((p, i) => ({ id: p.id, sample: raw?.samples?.[i] ?? null })),
				};
			},
			{ points: PROBE_POINTS, pass },
		);

	const variant = WORLD === 'hall' ? { variant: 'hall' } : {};
	const moved = WORLD === 'hall' ? 'hall-column-0' : 'gallery-bench-centre';

	for (const step of STEPS) {
		await page.evaluate(() => (window.__draws.length = 0));
		await inWorker('globalThis.__marks = []');
		const before = await read();
		const t0 = await page.evaluate(() => performance.timeOrigin + performance.now());
		if (step === 'cold') {
			await page.evaluate(
				async ([opts, pose]) => {
					window.g4Exhibition.setTurn('stage');
					await window.g4Exhibition.load({ revisionId: 'cp09c-cold', preview: false, ...opts });
					window.g4Exhibition.setNamedPose(pose);
				},
				[variant, WORLD],
			);
		} else if (step === 'move') {
			await page.evaluate(
				([opts, id]) =>
					window.g4Exhibition.load({
						revisionId: 'cp09c-move',
						preview: false,
						edit: true,
						moved: { id, by: [0.5, 0, 0] },
						...opts,
					}),
				[variant, moved],
			);
		} else throw new Error(`no step ${step}`);

		const clocks = {};
		const probes = {};
		await keepPasses();
		let fresh = !before;
		const deadline = Date.now() + LIMIT_S * 1000;
		while (Date.now() < deadline) {
			const s = await read();
			if (s) {
				await keepPasses();
				fresh ||=
					!s.shown ||
					s.epoch !== before.epoch ||
					s.canvasId !== before.canvasId ||
					s.published !== before.published ||
					s.generation !== before.generation;
				if (fresh) {
					const m = measureStep(step, before, s);
					const at = Math.round(s.t - t0);
					if (m.failure) clocks.failure = m.failure;
					if (m.traced && clocks.traced === undefined) {
						clocks.traced = at;
						probes.base = await probe('base');
					}
					if (m.lit) clocks.lit ??= at;
					if (m.settled) {
						clocks.settled = at;
						probes.final = await probe('final');
						break;
					}
					// A solve that ended short of settling is not waited for.
					if (clocks.ended === undefined && !s.running && /^ws6-base-only/.test(s.reason ?? ''))
						clocks.ended = at;
				}
			}
			await page.waitForTimeout(30);
		}
		const end = await page.evaluate(async () => {
			const stage = window.__biskiqWorldQualification?.stage;
			const v = stage?.snapshot();
			return {
				draws: window.__draws,
				report: v?.caustic?.lastReport ?? null,
				stats: v?.caustic ? { ...v.caustic, lastReport: undefined } : null,
				worker: await stage?.causticWorkerStatus?.(),
			};
		});
		const inside = (await inWorker('globalThis.__marks ?? []')) ?? [];

		// Every generation that was installed, and when it was first seen drawn.
		const installs = [];
		let seen = before?.generation ?? null;
		for (const d of end.draws) {
			if (d.generation && d.generation !== seen) {
				seen = d.generation;
				installs.push({
					generation: d.generation,
					installed: Math.round(d.t - t0),
					provisional: d.provisional,
					labels: d.labels,
				});
			}
			const own = installs.find((entry) => entry.generation === d.presented?.generation);
			if (own && d.shown && d.presented.version === d.version) {
				own.drawn ??= Math.round(d.t - t0);
				if (d.presented.final) own.finalDrawn ??= Math.round(d.t - t0);
			}
		}
		const record = {
			step,
			clocks,
			installs,
			marks: inside.map((m) => ({ name: m.name, at: Math.round(m.t - t0) })),
			stats: end.stats,
			worker: end.worker,
			report: end.report,
			probes,
		};
		results.steps.push(record);
		console.log(
			JSON.stringify(
				{
					arm: ARM,
					world: WORLD,
					step,
					clocks,
					installs: installs.map((i) => ({ ...i, labels: i.labels?.filter((l) => /ws6/.test(l)) })),
					marks: record.marks,
					status: end.stats?.lastStatus,
					reason: end.stats?.lastReason,
				},
				null,
				1,
			),
		);
	}
} finally {
	results.placed = [...placed];
	writeFileSync(join(OUT, `${WORLD}-${ARM}.json`), JSON.stringify(results));
	if (results.errors.length) console.log('errors:', results.errors.slice(0, 8));
	await browser.close();
	await server.close();
}
