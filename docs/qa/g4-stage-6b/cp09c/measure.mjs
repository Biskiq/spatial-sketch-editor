/**
 * G4 CP09C: the production solve on the mounted page, read and not changed.
 *
 * The only thing added to the sources as Vite serves them is timestamps. A mark that no longer
 * finds its place fails the run. `ROOT` names another checkout, for the accepted control.
 *
 *   node tools/qualification/coord.mjs run --class=gpu-timing --owner=<who> --label=cp09c -- \
 *     node docs/qa/g4-stage-6b/cp09c/measure.mjs
 *
 *   WORLD=gallery|hall   STEPS=cold,move,supersede   LIMIT=<seconds a step>   ROOT=<checkout>
 *
 * `supersede` moves the thing, and moves it the other way once the light of that edit is drawn. It is
 * timed from the second edit. `page` and `worker` are the gaps in which that thread answered nothing.
 *   ARM=<name in the record>   ROUND=<repetition>   OUT=<folder>
 *
 * A record is never written over: a repetition that has one is refused. It is saved after every step.
 * It says which sources, harness, host and GPU it is of. Evidence is the same evidence only where all
 * of them are the same, the fault is none and `dirty` is false.
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpus, loadavg, tmpdir, totalmem } from 'node:os';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
const ROUND = process.env.ROUND ?? '1';
const RECORD = join(OUT, `${WORLD}-${ARM}-r${ROUND}.json`);
if (existsSync(RECORD)) throw new Error(`${RECORD} is there already`);
const git = (...args) => execFileSync('git', ['-C', ROOT, ...args]).toString().trim();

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
	// What the extension was made of, whole, as the base's continuation takes it.
	[
		'g4/ws6-caustic-continuation.ts',
		"labels.add('ws6-base-extended');",
		'design',
		false,
		`JSON.parse(JSON.stringify({ census: sourceIds, partition: { generation: activeMesh.partitionGeneration, leaves: activeLeafPatchKeys, refinement: plan?.partitionRefinement ?? null }, contexts: contexts.map((c) => ({ sourceId: c.source.sourceId, sampling: c.plan.getSpec(), planKey: c.plan.planKey, paths: c.pathBudget ?? null, guide: c.launchGuide?.key ?? null })), sources: walked.sources, milestones: walked.milestones, allocation: allocationReport }))`,
	],
	['optics/scene-host.ts', 'emit(context, counted({ reply: null, base:', 'base-sent', false],
	[
		'optics/scene-host.ts',
		'async function causticMilestoneProduct(context: BoundedProductContext): Promise<void> {',
		'step-arrived',
		true,
	],
	// The fine plan is here, whatever its base has come to by now.
	[
		'optics/scene-host.ts',
		'if (\n\t\t\t\t\t\tresult &&\n',
		'plan-solved',
		false,
		`result?.ok ? { partition: result.plan.partitionRefinement ?? null, sources: result.plan.sources.map((s) => [s.sourceId, s.exponent, s.targetPerReplicate, s.capRoots]), milestones: result.plan.milestones.map((m) => m.ranges.map((r) => [r.sourceId, r.replicateIndex, r.firstOrdinal, r.count])) } : null`,
		'before',
	],
	['optics/scene-host.ts', 'const refused = await tracing;', 'base-waited', false],
	[
		'optics/scene-host.ts',
		'emit(context, counted({ reply }) satisfies CausticAllocateOutput, true);',
		'plan-done',
		true,
	],
];
const placed = new Set();

/** Faults made on purpose, by name: [file, what is replaced, by what, …]. Each must find its place. */
const FAULTS = {
	// The planner itself stops for long, after its pilots, with all that it holds still held.
	'late-plan': [
		'g4/ws6-caustic-continuation.ts',
		'observers.beginLook(look.plan);',
		'observers.beginLook(look.plan); await new Promise((done) => setTimeout(done, 20_000));',
	],
	// The opposite: one source that the base requires is late. All others are traced; nothing may show.
	'late-base': [
		'g4/ws6-caustic-continuation.ts',
		'const res: Traced | null = await traceOf(session)({',
		"if (sourceId === 'sun' && firstOrdinal === 0) await new Promise((done) => setTimeout(done, 20_000));\n\t\t\t\t\tconst res: Traced | null = await traceOf(session)({",
		"timings['resident-ahead'] = (timings['resident-ahead'] ?? 0)",
		"if (firstOrdinal === 0) __mark('source-traced', sourceId);\n\t\t\t\t\ttimings['resident-ahead'] = (timings['resident-ahead'] ?? 0)",
	],
	// No base can be committed to.
	'refuse-base': [
		'g4/ws6-caustic-continuation.ts',
		'if (!own.ok)',
		'if (own)',
	],
	// The roots are drawn anew and nothing is renamed: every plan, recipe, aim and weight is the same.
	// Both the CPU's replay and the GPU's trace take an aim's numbers here. Pilots are left alone.
	'base-redrawn': [
		'g4/path-budgets.ts',
		"JSON.stringify(['g4-path/v2', stream, sourceId,",
		"JSON.stringify(['g4-path/v2', stream.endsWith(':production') ? (__mark('redrawn', [sourceId, replicateId, occurrence]), `${stream}:redrawn`) : stream, sourceId,",
	],
	// Defective, kept for its record: it renames the paths of the traces and not of their recipes,
	// so that replay refuses `sampling-recipe-mismatch` and the extension falls back.
	'base-perturbed': [
		'g4/ws6-caustic-continuation.ts',
		'designEpoch,\n\t\t\t\t\tlaunchGuide,\n\t\t\t\t);',
		"settled ? `${designEpoch}:perturbed` : designEpoch,\n\t\t\t\t\tlaunchGuide,\n\t\t\t\t);",
		// A source with a path budget draws by the budget's own stream.
		'contexts.push({ source, plan: samplingPlan, launchGuide, pathBudget });',
		'contexts.push({ source, plan: samplingPlan, launchGuide, pathBudget: settled && pathBudget ? { ...pathBudget, stream: `${pathBudget.stream}:perturbed` } : pathBudget });',
	],
	// The relay of the worker's commands fails once, as the base is first drawn.
	'broken-relay': [
		'optics/device-service.ts',
		'if (ran.error) throw ran.error;',
		"if (ran.error || (globalThis as any).__breakRelay) {\n(globalThis as any).__breakRelay = false;\nthrow ran.error ?? new Error('cp09c-broken-relay');\n}",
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
		const fault = FAULT && FAULTS[FAULT];
		const faulted = fault && id.endsWith(`/src/lib/render/${fault[0]}`);
		// Material ids are random and handed out in the order that loads end in, and every key of a plan
		// hashes them. With `PIN` a material is named by what it is, so that two records compare key
		// for key. Materials alike in all of this share a name, in both records alike: the records'
		// probes must equal those of a run without `PIN`.
		const pinned = process.env.PIN && id.endsWith('/src/lib/render/optics/drawable-id.ts');
		if (pinned) {
			const own = 'names.get(material)?.id ?? material.uuid;';
			const twin = '{ id: twin.uuid }';
			if (out.split(own).length !== 2 || out.split(twin).length !== 2)
				throw new Error('material ids were not pinned');
			const called = (of) =>
				`((m: any) => 'material:' + JSON.stringify([m.type, m.name, m.color?.getHexString(), m.roughness, m.metalness, m.transmission, m.ior, m.opacity, m.side, m.transparent, m.emissive?.getHexString(), m.emissiveIntensity, m.map?.name, m.userData?.key]))(${of})`;
			out = out
				.replace(own, () => `names.get(material)?.id ?? ${called('material')};`)
				.replace(twin, () => `{ id: ${called('twin')} }`);
			placed.add('pin');
		}
		if (here.length === 0 && !faulted && !pinned) return null;
		if (faulted) {
			for (let i = 1; i < fault.length; i += 2) {
				if (out.split(fault[i]).length !== 2) throw new Error(`fault "${FAULT}" found no place`);
				out = out.replace(fault[i], () => fault[i + 1]);
			}
			placed.add(`fault:${FAULT}`);
		}
		for (const [, needle, name, inControl, meta, side] of here) {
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
			// What the mark says is read where it stands, after what is looked for.
			if (meta && side !== 'before') line = out.indexOf('\n', at) + 1;
			out = `${out.slice(0, line)}__mark('${name}'${meta ? `, ${meta}` : ''});\n${out.slice(line)}`;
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
const results = {
	world: WORLD,
	arm: ARM,
	round: Number(ROUND),
	steps: [],
	errors: [],
	identity: {
		// What is measured, and what measures it. A checkout's documents are not part of either.
		sources: git('rev-parse', 'HEAD:apps/editor/src'),
		head: git('rev-parse', 'HEAD'),
		dirty: git('status', '--porcelain', '--', 'apps/editor', 'packages') !== '',
		harness: createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex'),
		fault: process.env.FAULT ?? null,
		pinnedMaterialIds: Boolean(process.env.PIN),
		steps: STEPS,
		limitS: LIMIT_S,
		node: process.version,
		browser: browser.version(),
		host: `${cpus()[0].model} ${Math.round(totalmem() / 2 ** 30)} GB`,
		load: [loadavg()[0]],
		began: new Date().toISOString(),
	},
};
const save = () => writeFileSync(RECORD, JSON.stringify({ ...results, placed: [...placed] }));

/** A timer of the worker: a gap is a time in which no message could have reached it either. */
const BEAT = `globalThis.__gaps ??= (() => {
	const gaps = [];
	let last = performance.now();
	setInterval(() => {
		const now = performance.now();
		if (now - last > 80) gaps.push({ t: performance.timeOrigin + last, ms: Math.round(now - last) });
		last = now;
	}, 5);
	return gaps;
})()`;
try {
	const context = await browser.newContext({ viewport: { width: 1920, height: 600 } });
	const page = await context.newPage();
	// Once in each worker, as it starts. A timer that does not fire is a thread that answers nothing.
	page.on('worker', (worker) => {
		if (/scene\.worker/.test(worker.url())) worker.evaluate(BEAT).catch(() => {});
	});
	page.on('console', (m) => {
		if (m.type() === 'error') results.errors.push(m.text().slice(0, 400));
	});
	page.on('pageerror', (e) => results.errors.push(String(e).slice(0, 400)));
	await page.goto(url, { waitUntil: 'domcontentloaded' });
	await page.waitForFunction(() => Boolean(window.g4Exhibition?.load), null, { timeout: 60000 });
	const gpu = await page.evaluate(async () => {
		const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
		const { vendor, architecture, device, description } = adapter?.info ?? {};
		return adapter ? { vendor, architecture, device, description } : null;
	});
	if (!gpu) throw new Error('no WebGPU adapter');
	results.identity.gpu = gpu;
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
		const gaps = (window.__gaps = []);
		let beat = performance.now();
		const tick = () => {
			const at = performance.now();
			if (at - beat > 80) gaps.push({ t: performance.timeOrigin + beat, ms: Math.round(at - beat) });
			beat = at;
			const now = window.__read();
			// The probes are read from the traced picture's own passes, kept only when asked.
			const stage = window.__biskiqWorldQualification?.stage;
			if (stage && (stage !== window.__kept || now?.canvasId !== window.__keptOn)) {
				stage.setPassCapture?.(true);
				window.__kept = stage;
				window.__keptOn = now?.canvasId;
			}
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

	const now = () => page.evaluate(() => performance.timeOrigin + performance.now());
	const edit = (revisionId, by) =>
		page.evaluate(
			([opts, id, revisionId, by]) =>
				void window.g4Exhibition.load({ revisionId, preview: false, edit: true, moved: { id, by }, ...opts }),
			[variant, moved, revisionId, by],
		);

	for (const step of STEPS) {
		if (step === 'supersede') {
			const first = await read();
			await edit('cp09c-first', [0.75, 0, 0]);
			const deadline = Date.now() + LIMIT_S * 1000;
			for (;;) {
				const s = await read();
				if (s?.shown && s.generation !== first.generation && s.presented?.generation === s.generation)
					break;
				if (Date.now() > deadline) throw new Error('no light of the edit to supersede');
				await page.waitForTimeout(30);
			}
		}
		await page.evaluate(() => {
			window.__draws.length = 0;
			window.__gaps.length = 0;
		});
		await inWorker('(globalThis.__marks = [], globalThis.__gaps && (globalThis.__gaps.length = 0))');
		const before = await read();
		const t0 = await now();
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
			await edit('cp09c-move', [0.5, 0, 0]);
		} else if (step === 'supersede') {
			await edit('cp09c-second', [-0.5, 0, 0]);
		} else throw new Error(`no step ${step}`);

		const clocks = {};
		const probes = {};
		let fresh = !before;
		// Since when a solve that was refused or withheld has been at rest.
		let stopped = null;
		const deadline = Date.now() + LIMIT_S * 1000;
		while (Date.now() < deadline) {
			const s = await read();
			if (s) {
				// What the edit before still brings in is not light of this one.
				if (step === 'supersede' && s.epoch === before.epoch) {
					await page.waitForTimeout(30);
					continue;
				}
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
					if (m.traced && FAULT === 'broken-relay' && clocks.broke === undefined) {
						clocks.broke = at;
						await page.evaluate(() => (globalThis.__breakRelay = true));
					}
					if (m.lit) clocks.lit ??= at;
					if (m.settled) {
						clocks.settled = at;
						probes.final = await probe('final');
						break;
					}
					// A solve that ended short of settling is not waited for.
					const short =
						m.failure ||
						(!s.running &&
							(/^ws6-base-only/.test(s.reason ?? '') ||
								['withheld', 'refused', 'failed'].includes(s.status)));
					stopped = short ? (stopped ?? at) : null;
					if (stopped !== null && at - stopped > 5000) {
						clocks.ended = stopped;
						break;
					}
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
		// `null` where the thread was never watched, which is not the same as no gap.
		const within = (list) =>
			list?.filter((g) => g.t >= t0).map((g) => ({ at: Math.round(g.t - t0), ms: g.ms })) ?? null;
		const gaps = {
			page: within(await page.evaluate(() => window.__gaps)),
			worker: within(await inWorker('globalThis.__gaps')),
		};

		// Every generation that was installed, and when it was first seen drawn.
		const installs = [];
		let seen = before?.generation ?? null;
		for (const d of end.draws) {
			if (d.generation && d.generation !== seen) {
				seen = d.generation;
				installs.push({
					generation: d.generation,
					installed: Math.round(d.t - t0),
					// Of the World as it is since this step, not of the one before.
					current: d.epoch !== before?.epoch,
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
			gaps,
			// A mark that the step should have passed and did not: the run is not what it says.
			missing: MARKS.filter(
				([, , name, inControl]) => (ROOT === HERE || inControl) && !inside.some((m) => m.name === name),
			).map(([, , name]) => name),
			marks: inside.map((m) => ({ name: m.name, at: Math.round(m.t - t0), meta: m.meta })),
			stats: end.stats,
			worker: end.worker,
			report: end.report,
			probes,
		};
		results.steps.push(record);
		results.identity.load.push(loadavg()[0]);
		save();
		console.log(
			JSON.stringify(
				{
					arm: ARM,
					world: WORLD,
					step,
					clocks,
					installs: installs.map((i) => ({ ...i, labels: i.labels?.filter((l) => /ws6/.test(l)) })),
					marks: record.marks.map(({ name, at }) => ({ name, at })),
					gaps: Object.fromEntries(
						Object.entries(gaps).map(([thread, list]) => [
							thread,
							list && { n: list.length, longest: [...list].sort((a, b) => b.ms - a.ms).slice(0, 4) },
						]),
					),
					missing: record.missing,
					status: end.stats?.lastStatus,
					reason: end.stats?.lastReason,
				},
				null,
				1,
			),
		);
	}
} finally {
	save();
	if (results.errors.length) console.log('errors:', results.errors.slice(0, 8));
	await browser.close();
	await server.close();
}
