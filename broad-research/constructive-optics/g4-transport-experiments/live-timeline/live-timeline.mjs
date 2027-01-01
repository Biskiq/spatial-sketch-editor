// The live editor, clock by clock: mounts the exhibition as the qualification harness does and times
//   first      first observed publication (may precede the draw)
//   traced     first observed draw of the current traced light, including a prefix
//   lit        the first traced picture of the finished light
//   settled    the last pass of that picture
// for each step of STEPS: cold, preview, stage (switch views), camera (move the view), cpu or gpu (the same view by that tracer), relight (one lamp at half), sky (× 1.5), hour (the sun moves), move (a bench or a column, half a metre), moveglass (the glass orb), movedim (as move, beside a lamp at half), undo (as it was), replace (another source), supersede (a second edit AFTER=6 seconds into the first), supersedelook (a second edit once the first shows its first look), previewcold (as cold, in the detached Preview).
//
//   ED=<checkout>/apps/editor OUT=<folder> STEPS=cold,preview,stage node live-timeline.mjs <tag>
//
// PROFILE=1 samples every worker's stack, so `timeline-blocks.py` can say what each stretch was spent on.
// REFERENCE=1 traces every pixel 256 times from a pose 10 µm away: the same picture from other random numbers.
// FRAMES=1 draws something every frame and says how far apart the frames of each step were.
// LOAD='{"variant":"hall"}' POSE=hall CAMERA=hallLower shows the Grand Hall instead of the gallery.
// TRACER=cpu has the CPU trace every view.
// TASKS=1 writes every worker task over 16 ms, and the garbage collection in it, to tasks.json, by the script of its worker. PROFILE=1 adds long tasks to the tile workers, whose profiler it restarts every 2 s; TASKS=gpu also the GPU process's own spans of 100 ms and more, to gpu-tasks.json.
// HEAP=1 reads the JavaScript memory of the page and every worker each second. They share one space of 4 GB.
// ALLOC=1 samples what each worker keeps past young collections, also when it is dropped later: <worker>-<n>.heapprofile.
// LIVE=<megabytes> samples what each worker still holds, and writes it each time that its memory grows by so much: <worker>-<seconds>.live.json.
// BUDGET='{"rootsPerReplicate":32768}' gives the solve other limits than the usual.
// DRAWS=1 writes to draws.json, for every change that a frame showed, which light the picture was traced from, and what the worker holds after each step.
// FAULT=before breaks the final look of the first solve in its worker, once its light is made and before it takes the place of the first look; FAULT=after breaks it right after that. Needs DRAWS=1.
// The steps `lose` and `losemid` kill the GPU process, at rest and AFTER=<seconds> into the solve of an edit.
// SURFACE=preview makes every edit on the detached Preview, which `previewcold` has opened.
// DEVICE=private lets the worker solve on a device of its own instead of that of the Canvas.
// GPULOG=1 writes to gpu.json when the worker submitted to its device, with which kernels, had it done, and read back. Needs DRAWS=1.
// PARENTS=1 writes to parents.json what the GPU buffers of every finished light hold when it is installed and when it is let go of,
// and which kernels' callers bound them in between. PARENTS=break writes one word into the first light, as the check must notice. Needs DRAWS=1.
// MODE=incumbent, resident-stochastic or resident-integrated picks the arm that the worker solves with; the shipped one is resident-integrated.
// SALT=<text> gives every estimation stream (photons, gather, planar) other random numbers; pilots and the plan they make keep theirs.
// CAPTURE=1 writes capture.json: the replicates of every goal that the finished light missed or that had no support,
// by stable ID, or of the goals that WANT=<another capture.json> lists. It makes the tables, so its times are not to be compared.
// DIGEST=1 writes digest.json: for each finished solve a SHA-256 of every goal, target and per-replicate value, by source and
// technique, sent in pieces so that no World is too big. It makes the tables too. Two arms agree where the digests do.
// REUSE=off has no solve answered from a whole finished World, so an edit shows what each stage repairs by itself.
// REPAIR=off disables the routes in FORGET. Add REUSE=off for the relightable solve.
// Check arm.json's forgotten and per-consumer counters before claiming fresh work.
// PEAKS=1 says in arm.json who held the memory of the GPU at its highest.
// FRESH=<number> makes every kernel of the worker that solves new to the driver, so that it is compiled as for the first time.
// arm.json holds the settings, the arm, the salt, the head of the checkout and, for every step, the raw per-source results and the counters of the GPU stages.
// PLAN=1 prints settings. PLAN=check parses the requested probes without starting a server or browser.
// PLAN=here reports browser, adapter, screen and power. None of these measure.
// ROUND=<text> names the runs that were taken one after the other to be compared.
// `complete` in arm.json says that every step of STEPS was measured; a study resumes no run without it.
// `loaded` in arm.json lists every file of the checkout that the page or a worker of it was made of, which is what may be told from the rest of the fixture.
// QUICK=1 skips screenshots and stops at lit by default. SETTLE=1 also observes the final draw.
// SETTLE=0 leaves a step at its first finished picture. `timeline-pictures.py` scores the saved pictures.
// A GPU view refusal stops the run. ALLOW_FALLBACK=1 records it and continues for diagnosis only.
import { measureStep, observeDraws } from './timeline-clocks.mjs';
import { createRequire } from 'node:module';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, release, totalmem } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const quick = process.env.QUICK === '1';
const allowFallback = process.env.ALLOW_FALLBACK === '1';
const { ED: ed, OUT, STEPS = 'cold', PROFILE, REFERENCE, FRAMES, SETTLE = quick ? '0' : '1', LIMIT = '900', POSE = 'gallery', CAMERA = 'west', TRACER, TASKS, HEAP, ALLOC, LIVE, DRAWS, FAULT, SURFACE = 'stage', DEVICE, GPULOG, MODE, SALT, REUSE, REPAIR, FRESH, PLAN, ROUND, PEAKS, CAPTURE, WANT, DIGEST, PARENTS } = process.env;
if (PARENTS && !DRAWS) throw new Error('PARENTS needs DRAWS=1.');
if (CAPTURE && DIGEST) throw new Error('Use CAPTURE or DIGEST, not both.');
if (!['0', '1'].includes(SETTLE)) throw new Error('Use SETTLE=0 or SETTLE=1.');
if (MODE && !['incumbent', 'resident-stochastic', 'resident-integrated'].includes(MODE)) throw new Error(`No arm is called ${MODE}.`);
if (FAULT && !['before', 'after'].includes(FAULT)) throw new Error('FAULT is before or after.');
const [tag] = process.argv.slice(2);
if (!ed || (!PLAN && (!OUT || !tag))) throw new Error('ED, OUT and a tag are needed.');
const git = (...args) => execFileSync('git', ['-C', ed, ...args]).toString().trim();
/** What the page is made of besides the sources: the scene, its assets, the packages and the locked modules. */
const FIXTURE = [
	':(top,glob)apps/editor/tests/e2e/g4-stage-6b/*', ':(top)apps/editor/tests/e2e/i2-qualification', ':(top,glob)apps/editor/tests/lib/render/g4/stage-6*',
	':(top)apps/editor/static', ':(top)packages', ':(top)package-lock.json',
];
const settings = {
	ed, head: git('rev-parse', 'HEAD'), sources: git('rev-parse', 'HEAD:apps/editor/src'), changed: git('status', '--short', '--', 'src').split('\n').filter(Boolean).length,
	harness: createHash('sha256').update(readFileSync(new URL(import.meta.url)))
		.update(readFileSync(new URL('./timeline-clocks.mjs', import.meta.url))).digest('hex'),
	drawClock: 1, quick, allowFallback,
	fixture: createHash('sha256').update(git('ls-files', '--full-name', '-s', '--', ...FIXTURE)).digest('hex'),
	fixtureChanged: git('status', '--short', '--', ...FIXTURE).split('\n').filter(Boolean).length,
	mode: MODE ?? null, salt: SALT ?? null, reuse: REUSE ?? 'on', repair: REPAIR ?? 'on', fresh: FRESH ?? null, budget: JSON.parse(process.env.BUDGET ?? 'null'),
	pose: POSE, camera: CAMERA, steps: STEPS, settle: SETTLE, limit: LIMIT, device: DEVICE ?? 'canvas', cpu: cpus()[0].model,
	// Whatever else changes what is drawn, or costs time while it is measured.
	other: Object.fromEntries(['LOAD', 'TRACER', 'SURFACE', 'LAMP', 'HOUR', 'AFTER', 'FAULT', 'PROFILE', 'REFERENCE', 'FRAMES', 'TASKS', 'HEAP', 'ALLOC', 'LIVE', 'DRAWS', 'GPULOG', 'PARENTS', 'PEAKS', 'SPANS', 'CAPTURE', 'DIGEST'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
};
if (PLAN && PLAN !== 'here' && PLAN !== 'check') {
	console.log(JSON.stringify(settings));
	process.exit(0);
}
const dir = `${OUT}/${tag}`;
if (!PLAN) mkdirSync(dir, { recursive: true });
const req = createRequire(ed + '/package.json');
const { createServer, transformWithEsbuild } = await import(req.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));
const { chromium } = req('playwright');
const PORT = 9300 + (process.pid % 600);
/** How the worker opens its device, here and in checkouts from before the Canvas lent it one. */
const openerIn = (code) =>
	['keepDevice(() => (hostOptions.openDevice ?? openDevice)()', 'opened ??= (hostOptions.openDevice ?? openDevice)()', 'opened ??= openDevice()'].find((way) => code.includes(way)) ?? 'opened ??= openDevice()';
/** The device is kept by a function that opens it; written out, so that more can follow. */
const written = (code) => code.replace('keepDevice(hostOptions.openDevice ?? openDevice)', 'keepDevice(() => (hostOptions.openDevice ?? openDevice)())');
/** Lets this harness look into the worker, and break it. The sources stay as they are. */
const opened = {
	name: 'open-scene-host',
	enforce: 'pre',
	transform(code, id) {
		if (!/optics\/scene-host\.ts/.test(id)) return;
		code = written(code);
		const put = (at, text) => {
			if (code.split(at).length !== 2) throw new Error(`scene-host.ts no longer has one "${at}".`);
			code = code.replace(at, () => text);
		};
		put('const activeContinuations =', 'const activeContinuations = (globalThis as any).__continuations =');
		put('const capacity: OpticalCapacity =', 'const capacity: OpticalCapacity = (globalThis as any).__capacity =');
		put('const generations =', 'const generations = (globalThis as any).__generations =');
		if (GPULOG)
			put(openerIn(code), `${openerIn(code)}.then((device: any) => {
				const log: unknown[] = ((globalThis as any).__gpuLog = []);
				const now = () => Math.round(10 * (performance.timeOrigin + performance.now())) / 10;
				if (!device) return device;
				const { submit, onSubmittedWorkDone, writeBuffer } = device.queue;
				let bytes = 0;
				device.queue.writeBuffer = function (...a: any[]) { bytes += a[4] ?? a[2].byteLength; return writeBuffer.apply(this, a); };
				const kernels = new WeakMap<object, string>(), work = new WeakMap<object, string[]>();
				const compile = device.createComputePipelineAsync;
				device.createComputePipelineAsync = function (d: any) { return compile.call(this, d).then((made: any) => { kernels.set(made, d.compute.entryPoint ?? 'main'); return made; }); };
				const encode = device.createCommandEncoder;
				device.createCommandEncoder = function (...a: any[]) {
					const encoder = encode.apply(this, a), ran: string[] = [];
					const { beginComputePass, finish } = encoder;
					encoder.beginComputePass = function (...b: any[]) {
						const pass = beginComputePass.apply(this, b), { setPipeline, dispatchWorkgroups } = pass;
						let own = '?';
						pass.setPipeline = function (of: any) { own = kernels.get(of) ?? '?'; return setPipeline.call(this, of); };
						pass.dispatchWorkgroups = function (...n: any[]) { ran.push(own + ' ' + n.join('x')); return dispatchWorkgroups.apply(this, n); };
						return pass;
					};
					encoder.finish = function (...b: any[]) { const done = finish.apply(this, b); work.set(done, ran); return done; };
					return encoder;
				};
				device.queue.submit = function (...a: any[]) { log.push(['submit', now(), bytes, a[0].flatMap((one: object) => work.get(one) ?? [])]); bytes = 0; return submit.apply(this, a); };
				device.queue.onSubmittedWorkDone = function () { const from = now(); return onSubmittedWorkDone.apply(this).then(() => void log.push(['done', from, now()])); };
				const create = device.createBuffer;
				device.createBuffer = function (d: any) {
					const buffer = create.call(this, d);
					const map = buffer.mapAsync;
					if (d.usage & 1) buffer.mapAsync = function (...a: any[]) { const from = now(); return map.apply(this, a).then(() => void log.push(['map', from, now(), a[2]])); };
					return buffer;
				};
				return device;
			})`);
		const broken = `if (request.finalSeal && !(globalThis as any).__broken) { (globalThis as any).__broken = true; throw new Error('injected'); }`;
		if (FAULT === 'before') put('const sealedRanges = entry.continuation.sealedRanges;', `${broken}\nconst sealedRanges = entry.continuation.sealedRanges;`);
		if (FAULT === 'after') put(`if (request.finalSeal) releaseEntry(entry, 'sealed');`, `${broken}\nif (request.finalSeal) releaseEntry(entry, 'sealed');`);
		return code;
	},
};
/**
 * What an edit would take over from an earlier World, by the place where it is looked up: nothing is found
 * there with REPAIR=off, and REFUSE counts how often something would have been. This stress control can
 * also remove reuse within a solve. Do not attribute the whole time difference to one cache. Preserve aims.
 */
const FORGET = [
	['charts-and-supports', 'g4/receiver-coverage', 'const recent = recentMeshes.flatMap((ref) => {', 'REFUSE(recentMeshes.length); const recent = ([] as typeof recentMeshes).flatMap((ref) => {'],
	['cuts', 'g4/kept-cuts', 'const pieces = kept.get(occurrence.world)?.pieces;', 'REFUSE(kept.has(occurrence.world)); const pieces = undefined as ReturnType<typeof kept.get>["pieces"] | undefined;'],
	['planning', 'g4/kept-planning', 'const canReuse = previous !== null && previous.edgeM === edgeM;', 'REFUSE(previous !== null); const canReuse = false;'],
	['planning-store', 'g4/kept-design', 'return planningEntry?.state ?? null;', 'REFUSE(planningEntry !== null); return null;'],
	['validation-regions', 'g4/ws6-adaptive-mesh', 'if (input.directory && input.previous && input.previous.votesKey === votesKeyNow) {', 'if (input.directory && input.previous && input.previous.votesKey === votesKeyNow && REFUSE(true)) {'],
	['operator-topology', 'g4/ws6-reconstruction', 'const known = kept?.[slot];', 'REFUSE(kept?.[slot] !== null && kept?.[slot] !== undefined); const known = null as MeshTopology | null;'],
	['receivers', 'g4/receiver-geometry-cache', 'const found = state.left.find(', 'REFUSE(state.left.length); const found = ([] as typeof state.left).find('],
	['overlaps', 'g4/kept-overlaps', 'const found = find(worlds[i]!);', 'const mine = worlds[i] === same; REFUSE(!mine && find(worlds[i]!)); const found = mine ? find(worlds[i]!) : undefined;'],
	['design', 'g4/kept-design', 'const at = held.findIndex(({ keys }) => keys.has(key));', 'REFUSE(held.some(({ keys }) => keys.has(key))); const at = -1 as number;'],
	['lanes', 'g4/kept-lanes', 'get: (slot) => solves.flatMap(({ lanes }) => lanes.get(slot) ?? []),', 'get: (slot) => (REFUSE(solves.length), []),'],
	['pilot-paths', 'g4/pilot-repair', 'if (!list || list.length === 0) return null;', 'if (!list || list.length === 0 || !REFUSE(true)) return null;'],
	['paths', 'gpu-photons/kept-paths', 'if (!entry || entry.key !== keys.get(range.sourceId)) return null;', 'if (!entry || !REFUSE(true)) return null;'],
	['photon-pages', 'gpu-photons/resident-photons', 'const prevSnap = repairBySlot.get(slotKey);', 'REFUSE(repairBySlot.has(slotKey)); const prevSnap = undefined as ReturnType<typeof repairBySlot.get>;'],
	['photon-undo', 'gpu-photons/resident-photons', 'const undoList = undoBySlot.get(slotKey);', 'REFUSE(undoBySlot.get(slotKey)?.some((entry) => entry.exactKey === exactKey)); const undoList = undefined as ReturnType<typeof undoBySlot.get>;'],
	['gather', 'gpu-photons/kept-gather', 'const own = kept;', 'REFUSE(kept); const own = null as typeof kept;'],
	['lit-photons', 'g4/kept-lit', 'let read = found?.world === name ? found : null;', 'let read = found?.world === name && REFUSE(true) ? found : null;'],
	['pilots', 'gpu-photons/kept-pilots', 'if (!best) return null;', 'if (!best || !REFUSE(true)) return null;'],
	['table-ranges', 'gpu-view/shared-tables', 'const before = tables.last.get(kind);', 'const before = tables.last.get(kind); REFUSE(before);'],
	['table-copies', 'gpu-view/shared-tables', 'const from = before?.buffer && before.words.length === words.length ? before : null;', 'const from = null as typeof before | null;'],
	['ordinary-rays', 'diffuse/engine', 'let previous = prior && prior.optionsKey === optionsKey ? prior : null;', 'let previous = prior && prior.optionsKey === optionsKey && !(request.changes.length && !REFUSE(true)) ? prior : null;'],
	['ordinary-solves', 'diffuse/kept-solves', 'const found = left.find(({ kept }) => kept.key === key)?.kept;', 'REFUSE(left.some(({ kept }) => kept.key === key)); const found = undefined as KeptSolve<Told> | undefined;'],
	['links', 'diffuse/kept-links', 'if (JSON.stringify(now.fog) !== before.medium) return same;', 'REFUSE(true); if (before) return same;'],
	['light', 'gpu-photons/resident-light', 'const earlier = recent.map((one) =>', 'REFUSE(recent.length); const earlier = ([] as typeof recent).map((one) =>'],
	['restrictions', 'gpu-photons/kept-restrictions', 'if (at < 0) return null;', 'if (at < 0) return null; REFUSE(true); drop(kept[at]!); return null;'],
];
const forgotten = new Set();
const wanted = WANT ? JSON.parse(readFileSync(WANT, 'utf8')).rows.map((row) => row.objectiveId) : null;
let captures = 0;
/** Picks the arm, the random numbers and what may be reused, inside the worker that solves. */
const arm = {
	name: 'pick-arm',
	enforce: 'pre',
	transform(code, id) {
		if (/\/render\/transport\/stage\.ts(\?|$)/.test(id)) return observeDraws(code);
		const given = code;
		const put = (at, text) => {
			if (code.split(at).length !== 2) throw new Error(`${id} no longer has one "${at}".`);
			code = code.replace(at, () => text);
		};
		if (PARENTS && /g4\/resident-generation\.ts/.test(id)) {
			put('lateField(payload.field)?.hold();', `lateField(payload.field)?.hold();
			(globalThis as any).__parents?.('installed', entry.generationId, lateField(payload.field), payload);`);
			put('lateField(entry.payload?.field)?.letGo();', `(globalThis as any).__parents?.('released', entry.generationId, lateField(entry.payload?.field), entry.payload);
			lateField(entry.payload?.field)?.letGo();`);
			return code;
		}
		if (/\/render\/transport\/host\.ts(\?|$)/.test(id)) {
			// A missing GPU never reaches gpu.begin(), so the production refusal label is absent.
			put('if (gpu && !gpuTile)', "if (!gpu && job.tracer !== 'cpu') labels.add('gpu-view-refused:unavailable'); if (gpu && !gpuTile)");
			return code;
		}
		if (/g4\/ws6-caustic-continuation\.ts/.test(id)) {
			if (SALT) put("const pathStream = (stage: string) => `${job.designEpochTag ?? ''}:${stage}`;", `const pathStream = (stage: string) => \`\${job.designEpochTag ?? ''}:\${stage}\${stage.startsWith('pilot-') ? '' : ${JSON.stringify(':' + SALT)}}\`;`);
			if (CAPTURE || DIGEST) put('const wantsTables = Boolean(', 'const wantsTables = Boolean(true ||');
			if (DIGEST)
				put(`if (observers.onTerminalReplicates)
				observers.onTerminalReplicates({`, `if (wantsTables)
				((own: any) => {
					(globalThis as any).__replicates = own;
					const solve = ((globalThis as any).__digests = ((globalThis as any).__digests ?? 0) + 1);
					const { targets, techniques, leafIds, ...rest } = own;
					const { objectives, ...other } = targets;
					const lists: [string, any[]][] = [
						...Object.entries({ ...rest, ...Object.fromEntries(Object.entries(other).map(([k, v]) => ['targets.' + k, v])) }).map(([k, v]): [string, any[]] => [k, Array.isArray(v) || ArrayBuffer.isView(v) ? Array.from(v as any) : [v instanceof Map ? [...v] : v]]),
						['leafIds', leafIds ?? []], ['objectives', objectives],
						...techniques.flatMap((t: any): [string, any[]][] => [[t.sourceId + '/' + t.technique + '/roots', [t.roots]], [t.sourceId + '/' + t.technique + '/slots', t.slots]]),
					];
					void (async () => {
						for (const [name, list] of lists)
							for (let i = 0; i === 0 || i < list.length; i += 2000)
								await fetch(self.location.origin + '/__digest?' + new URLSearchParams({ solve: String(solve), name, count: String(list.length) }), { method: 'POST', body: JSON.stringify(list.slice(i, i + 2000), (_, v) => (ArrayBuffer.isView(v) ? Array.from(v as any) : v)) });
						await fetch(self.location.origin + '/__digest?' + new URLSearchParams({ solve: String(solve), done: '1' }), { method: 'POST', body: '' });
					})().catch((error) => void fetch(self.location.origin + '/__digest?' + new URLSearchParams({ solve: String(solve), failed: String(error) }), { method: 'POST', body: '' }));
				})({`);
			if (CAPTURE) {
				put(`if (observers.onTerminalReplicates)
				observers.onTerminalReplicates({`, `if (wantsTables)
				((own: any) => ((globalThis as any).__replicates = own))({`);
				put('observers.onTerminalInventory?.(terminalInventory);', `{
					const own = (globalThis as any).__replicates;
					const listed: string[] | null = ${JSON.stringify(wanted)};
					const rows = terminalInventory.rows.filter((row: any) => listed ? false : row.status === 'missed' || row.status === 'unsupported');
					const ids = new Set(listed ?? rows.map((row: any) => row.objectiveId));
					const kept = own.targets.objectives.flatMap((objective: any, i: number) => ids.has(objective.objectiveId) ? [i] : []);
					// What is asked for here may be longer than a string can be. That must not break the solve.
					const body = () => { try { return JSON.stringify({
						salt: ${JSON.stringify(SALT ?? null)},
						families: terminalInventory.families,
						reverse: (globalThis as any).__reverse ?? null,
						rows: rows.map(({ objectiveId, family, status, cause, target, se, dominantTechnique }: any) => ({ objectiveId, family, status, cause, target, se, dominantTechnique })),
						capture: {
							...own,
							designEpoch: own.designEpoch + ${JSON.stringify(SALT ? ':' + SALT : '')},
							targets: { ...own.targets, requiredCasters: [], objectives: kept.map((i: number) => own.targets.objectives[i]) },
							gatheredBySource: own.gatheredBySource?.map((scales: number[]) => scales.length ? kept.map((i: number) => scales[i]) : []),
							techniques: own.techniques.map((stream: any) => ({ ...stream, slots: stream.slots.filter((slot: any) => ids.has(slot.objectiveId)) })),
						},
					}); } catch (error) { return JSON.stringify({ failed: 'the capture is too big, name its goals with WANT: ' + error }); } };
					void fetch(self.location.origin + '/__capture', { method: 'POST', body: body() });
				}`);
			}
			if (REUSE === 'off') put('CausticRelightableStore | null = observers.relightable ?? null;', 'CausticRelightableStore | null = null;');
			return code;
		}
		// Which cells the reverse integral owned, and why it left the others.
		if (CAPTURE && /g4\/gathered-light\.ts/.test(id)) {
			put('const reverse = yield* freezeReverseGatherSteps({', 'const reverseFrom = performance.now();\n\tconst reverse = yield* freezeReverseGatherSteps({');
			put('const setup: GatherSetup = {', `(globalThis as any).__reverse = { ms: performance.now() - reverseFrom, cells: cells.count, sources: input.sources.map(({ sourceId, kind }: any) => [sourceId, kind]), owned: reverse.rows.map((row: any) => [row.source, row.cells.length]), excluded: reverse.excluded };
	const setup: GatherSetup = {`);
			return code;
		}
		// Who held what whenever the memory of the GPU stood higher than ever, by owner and class.
		if (PEAKS && /optics\/capacity\.ts/.test(id)) {
			put('peak.gpu = Math.max(peak.gpu, used.gpu);', `if (used.gpu > peak.gpu) {
				const now: Record<string, number> = {};
				for (const own of live) now[own.owner + '|' + own.residencyClass] = (now[own.owner + '|' + own.residencyClass] ?? 0) + own.gpu;
				(globalThis as any).__peak = { at: performance.timeOrigin + performance.now(), gpu: used.gpu, by: Object.fromEntries(Object.entries(now).filter(([, bytes]) => bytes > 0).sort((a, b) => b[1] - a[1])) };
			}
			peak.gpu = Math.max(peak.gpu, used.gpu);`);
			return code;
		}
		if (REPAIR === 'off')
			for (const [name, file, at, text] of FORGET) {
				if (!new RegExp(`/${file}\\.ts(\\?|$)`).test(id)) continue;
				const anchor = name === 'table-copies' && !code.includes(at) ? 'const from = before?.buffer ? before : null;' : at;
				put(anchor, text.replace('REFUSE(', `((globalThis as any).__forgotten ??= {}, (globalThis as any).__forget ??= ((name: string, there: unknown) => ((globalThis as any).__forgotten[name] = ((globalThis as any).__forgotten[name] ?? 0) + (there ? 1 : 0), false)))('${name}', `));
				forgotten.add(name);
			}
		// SPANS=1: when each step of the resident exchange began, and how long it took with what waited in it.
		if (process.env.SPANS && /(gpu-photons\/resident-display|diffuse\/resident-exchange)\.ts/.test(id)) {
			const timed = (head, name, label = JSON.stringify(name)) =>
				put(`${head}${name}(`, `${head}${name}(...all: any[]) {
	const from = performance.now();
	try { return await (${name}Timed as any)(...all); } finally { ((globalThis as any).__spans ??= []).push([${label}, Math.round(performance.timeOrigin + from), Math.round(10 * (performance.now() - from)) / 10]); }
}
${head}${name}Timed(`);
			if (/resident-display/.test(id)) {
				timed('async function ', 'run', "'run ' + all[2] + ' ' + all[4].total");
				for (const name of ['takeStale', 'answerPending', 'castAll', 'carrySums', 'sums', 'turnTo', 'settle', 'links']) timed('async function ', name);
				timed('async function ', 'follow', "'follow ' + all[4].stride + ' ' + all[4].points.length + (all[4].grow ? ' grow' : '')");
			} else for (const name of ['residentExchangePhase', 'residentSky']) timed('export async function ', name);
			return code;
		}
		// How the exchange of patches was put together, balanced and solved, for every update.
		if (/diffuse\/engine\.ts/.test(id)) {
			put("await lap('hierarchy');", `if (work.operatorRebuilt) {
				const parts: Record<string, [number, number]> = {};
				for (const { components } of operator.balance) for (const { outcome, rows } of components) parts[outcome] = [(parts[outcome]?.[0] ?? 0) + 1, (parts[outcome]?.[1] ?? 0) + rows];
				((globalThis as any).__exchange ??= []).push({ held: isHeld(operator), rows: operator.n, links: isHeld(operator) ? operator.nonzeros : operator.col.length, ...operator.device, sweeps: operator.balanceSweeps, parts });
			}
			await lap('hierarchy');`);
			put('const solveLiveFailure =', `((globalThis as any).__solves ??= []).push({ device: !!solution.device, caustic: !!causticResolution?.inject, status: solution.status, steps: solution.sweeps, q: solution.q, bound: solution.bound, ms: { ...work.milliseconds } });
			const solveLiveFailure =`);
		}
		if (!/optics\/scene-host\.ts/.test(id)) return code === given ? undefined : code;
		code = written(code);
		if (MODE) code = `(globalThis as any).__biskiqG4Mode = ${JSON.stringify(MODE)};\n${code}`;
		put('const gpuPhotons =', 'const gpuPhotons = (globalThis as any).__gpuPhotons =');
		put('const gpuRays =', 'const gpuRays = (globalThis as any).__gpuRays =');
		// What is copied from the device to here, by the function that asked for it.
		put(openerIn(code), `${openerIn(code)}.then((device: any) => {
			const maps: Record<string, { count: number; bytes: number }> = ((globalThis as any).__maps ??= {});
			if (!device) return device;
			const fresh = ${Number(FRESH ?? 0)};
			if (${Boolean(PARENTS)}) {
				const all = ((globalThis as any).__parentsLog ??= []);
				const held: Map<object, { id: string; name: string }> = new Map();
				const readers: Record<string, Record<string, number>> = ((globalThis as any).__parentReaders ??= {});
				const make = device.createBuffer, bind = device.createBindGroup, write = device.queue.writeBuffer;
				// Everything that may be read back or written over by this check.
				device.createBuffer = function (d: any) { return make.call(this, d.usage & 1 ? d : { ...d, usage: d.usage | 12 }); };
				const callerOf = () => String(new Error().stack).split('\\n').slice(2).map((l) => /at (?:async )?(\\S+)?.*\\/([\\w.-]+)\\.ts/.exec(l)).filter((m) => m && !/^(device|scene-host|record-runner|batches)/.test(m[2])).slice(0, 2).map((m) => m![2] + ':' + m![1]).join(' < ');
				const told = (what: string, buffer: object) => {
					const own = held.get(buffer);
					if (!own) return;
					const of = (readers[own.id] ??= {}), key = what + ' ' + own.name + ' by ' + callerOf();
					of[key] = (of[key] ?? 0) + 1;
				};
				device.createBindGroup = function (d: any) { for (const { resource } of d.entries) told('bound', resource?.buffer); return bind.call(this, d); };
				device.queue.writeBuffer = function (...a: any[]) { told('written', a[0]); return write.apply(this, a); };
				const sumOf = (bytes: ArrayBuffer) => { let h = 0x811c9dc5; for (const word of new Uint32Array(bytes, 0, bytes.byteLength >> 2)) h = Math.imul(h ^ word, 0x01000193); return h >>> 0; };
				const arrays = (value: any, out: string[] = [], seen = new Set<object>(), depth = 0): string[] => {
					if (!value || typeof value !== 'object' || seen.has(value) || depth > 8) return out;
					seen.add(value);
					if (ArrayBuffer.isView(value)) { const copy = new Uint8Array(value.byteLength + 3 & ~3); copy.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)); out.push(value.byteLength + ':' + sumOf(copy.buffer)); }
					else for (const key of Object.keys(value)) arrays(value[key], out, seen, depth + 1);
					return out;
				};
				let first = true;
				(globalThis as any).__parents = (event: string, id: string, late: any, payload: any) => {
					const light = late?.light;
					const row: any = { at: performance.timeOrigin + performance.now(), event, id, late: !!light, host: arrays(payload?.readback).join() , gpu: {} };
					all.push(row);
					if (!light) return;
					const buffers: [string, any][] = [['irradiance', light.irradiance], ['shown', light.shown]];
					for (const [source, { runs, placed }] of light.pages) buffers.push([source + '/first', runs[0]?.buffer], [source + '/second', runs[1]?.buffer], [source + '/placed', placed]);
					const there = buffers.filter(([, buffer]) => buffer);
					if (event === 'installed') for (const [name, buffer] of there) if (!held.has(buffer)) held.set(buffer, { id, name });
					if (event === 'released' && ${PARENTS === 'break'} && first) { first = false; write.call(device.queue, light.irradiance, 0, Uint32Array.of(0x3f9d70a4)); }
					// Asked before anything of it can be let go of: the device goes through its commands in order.
					const encoder = device.createCommandEncoder();
					const copies = there.map(([name, buffer]) => {
						const to = make.call(device, { size: buffer.size, usage: 9 });
						encoder.copyBufferToBuffer(buffer, 0, to, 0, buffer.size);
						return [name, to] as const;
					});
					device.queue.submit([encoder.finish()]);
					for (const [name, to] of copies) void to.mapAsync(1, 0, to.size).then(() => { const bytes = to.getMappedRange(0, to.size); row.gpu[name] = to.size + ':' + sumOf(bytes); to.unmap(); to.destroy(); }, (error: unknown) => { row.gpu[name] = 'failed ' + error; });
				};
			}
			if (fresh) {
				const make = device.createShaderModule;
				device.createShaderModule = function (d: any) {
					// Every entry point writes a number down for an invocation that there never is. It may not
					// return there: whatever comes before a barrier has to be the same for all.
					const own = d.code.replace(/(@compute[^{]*?fn \\w+\\(\\s*@builtin\\(global_invocation_id\\) (\\w+): vec3u[^{]*\\{)/g, (all: string, head: string, g: string) => head + ' if (' + g + '.x == ' + (4000000000 + fresh) + 'u) { neverSeen = ' + fresh + 'u; } ');
					const code = own === d.code ? own : own + '\\nvar<private> neverSeen: u32;';
					(globalThis as any).__freshened = ((globalThis as any).__freshened ?? 0) + (code === d.code ? 0 : 1);
					return make.call(this, { ...d, code });
				};
			}
			const taken = device.takenAlong;
			device.takenAlong = async function (buffer: any) {
				const bytes = await taken.call(this, buffer);
				const own = (maps['device-leave:taken'] ??= { count: 0, bytes: 0 });
				own.count += bytes ? 1 : 0;
				own.bytes += bytes?.byteLength ?? 0;
				return bytes;
			};
			const create = device.createBuffer;
			device.createBuffer = function (d: any) {
				const buffer = create.call(this, d);
				if (!(d.usage & 1)) return buffer;
				const map = buffer.mapAsync;
				buffer.mapAsync = function (...a: any[]) {
					const lines = String(new Error().stack).split('\\n').slice(2).filter((l) => /render\\//.test(l) && !/device|let-go/.test(l));
					const named = (line) => { const [, by, file] = /at (?:async )?(\\S+)?.*\\/([\\w.-]+)\\.ts/.exec(line ?? '') ?? [, '?', '?']; return file + ':' + by; };
					const own = (maps[named(lines[0]) + (/:(bring|fetch)$/.test(named(lines[0])) ? ' < ' + (lines.map(named).find((n) => !/^(packed-views|resident-solve|resident-light|patch-solve:bring|probe-classes:bring|resident-field-gpu:bring)/.test(n)) ?? named(lines[1])) : /^record-runner/.test(named(lines[0])) && d.label ? ' ' + d.label : '')] ??= { count: 0, bytes: 0 });
					own.count += 1;
					own.bytes += a[2] ?? d.size - (a[1] ?? 0);
					return map.apply(this, a);
				};
				return buffer;
			};
			return device;
		})`);
		return code;
	},
};
/** Tells of every device that a worker opens for itself. */
const counted = {
	name: 'count-devices',
	enforce: 'pre',
	transform(code, id) {
		if (!/gpu-view\/device\.ts/.test(id)) return;
		const at = 'export async function openDevice(): Promise<GpuDevice | null> {';
		if (!code.includes(at)) throw new Error('device.ts no longer opens devices the same way.');
		return code.replace(at, () => `${at}\nnew BroadcastChannel('gpu-devices').postMessage(String(globalThis.location?.pathname).split('/').pop());`);
	},
};
const plugins = [arm, counted, ...(DRAWS ? [opened] : [])];
if (PLAN === 'check') {
	const files = new Set(['transport/stage', 'transport/host', 'optics/scene-host', 'gpu-view/device',
		'g4/ws6-caustic-continuation', 'diffuse/engine']);
	if (PEAKS) files.add('optics/capacity');
	if (PARENTS) files.add('g4/resident-generation');
	if (process.env.SPANS) files.add('gpu-photons/resident-display').add('diffuse/resident-exchange');
	if (REPAIR === 'off') for (const [, file] of FORGET) files.add(file);
	for (const file of files) {
		const id = ed + '/src/lib/render/' + file + '.ts';
		let code = readFileSync(id, 'utf8');
		for (const plugin of plugins) code = plugin.transform(code, id) ?? code;
		await transformWithEsbuild(code, id, { loader: 'ts', tsconfigRaw: {} });
	}
	if (REPAIR === 'off' && forgotten.size !== FORGET.length) throw new Error('Incomplete repair control.');
	console.log(JSON.stringify({ parsed: files.size, disabled: [...forgotten], harness: settings.harness }));
	process.exit(0);
}
/** Takes what CAPTURE sends from the worker. */
const captured = Promise.withResolvers();
if (CAPTURE)
	plugins.push({
		name: 'take-capture',
		configureServer: ({ middlewares }) =>
			void middlewares.use('/__capture', async (request, response) => {
				const parts = [];
				for await (const part of request) parts.push(part);
				writeFileSync(`${dir}/capture.json`, Buffer.concat(parts));
				captures++;
				response.end();
				const head = parts.length === 1 && parts[0].length < 500 ? JSON.parse(parts[0]) : {};
				if (head.failed) captured.reject(new Error(head.failed));
				else captured.resolve();
			}),
	});
captured.promise.catch(() => {});
/** What DIGEST told of each finished solve. */
const digests = [];
if (DIGEST)
	plugins.push({
		name: 'take-digest',
		configureServer: ({ middlewares }) =>
			void middlewares.use('/__digest', async (request, response) => {
				const query = new URL(request.url, 'http://x').searchParams;
				const own = (digests[query.get('solve') - 1] ??= { lists: {} });
				if (query.has('name')) {
					const list = (own.lists[query.get('name')] ??= { count: +query.get('count'), hash: createHash('sha256') });
					const parts = await Array.fromAsync(request);
					for (const part of parts) list.hash.update(part);
					// DIGEST=slots keeps those lists whole, a line to a request, so that two runs can be compared value by value.
					if (DIGEST === 'slots' && query.get('name').endsWith('/slots')) appendFileSync(`${dir}/digest-${query.get('solve')}-${query.get('name').replace(/\W/g, '-')}.jsonl`, Buffer.concat([...parts, Buffer.from('\n')]));
					// A single value is kept, so that a difference can be read: a long one in a file of its own.
					if (list.count === 1) {
						const text = Buffer.concat(parts).toString();
						if (text.length < 20000) list.value = JSON.parse(text)[0];
						else if (text.length < 2 ** 24) writeFileSync(`${dir}/digest-${query.get('solve')}-${query.get('name').replace(/\W/g, '-')}.json`, text);
					}
				} else {
					for (const list of Object.values(own.lists)) list.sha256 = list.hash.digest('hex'), delete list.hash;
					if (query.has('done')) own.done = true;
					else own.failed = query.get('failed');
				}
				response.end();
			}),
	});
const server = await createServer({
	plugins,
	root: ed,
	configFile: ed + '/tests/e2e/g4-stage-6b/vite.config.ts',
	server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
	logLevel: 'error',
});
await server.listen();
const browser = await chromium.launch({
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal', `--remote-debugging-port=${PORT}`],
});
const top = git('rev-parse', '--show-toplevel');
/** Paths that the page asked for by itself: images, models, fonts. */
const asked = new Set();
/** Files of the checkout that went into what ran, by the server's own graph of modules and what was fetched. */
const loaded = () => {
	const modules = [...server.moduleGraph.fileToModulesMap.keys()];
	const fetched = [...asked].flatMap((path) => [ed + path, ed + '/static' + path, path.startsWith('/@fs/') ? path.slice(4) : '']);
	const own = [...modules, ...fetched].filter((file) => file.startsWith(top + '/')).map((file) => file.slice(top.length + 1));
	const tracked = new Set(git('ls-files', '--full-name', '--', ':(top)').split('\n'));
	return [...new Set(own)].filter((file) => tracked.has(file)).sort();
};
const record = { tag, ed, drawClock: settings.drawClock, quick, allowFallback, settle: SETTLE, steps: [], events: [], pictures: [], memory: [], log: [], load: [loadavg()], cpu: cpus()[0].model };
const t0 = performance.now();
const began = new Date().toISOString();
const at = () => +((performance.now() - t0) / 1000).toFixed(2);
try {
	const page = await browser.newPage({ viewport: { width: 1920, height: 600 } });
	await page.addInitScript(() => {
		window.privateDevices = [];
		new BroadcastChannel('gpu-devices').onmessage = ({ data }) => window.privateDevices.push(data);
	});
	if (DEVICE) await page.addInitScript((device) => (globalThis.__biskiqG4Device = device), DEVICE);
	page.on('console', (m) => m.type() === 'error' && record.log.push([at(), m.text().slice(0, 1800)]));
	// Chrome only warns about work on what was destroyed, and the picture may still look right.
	page.on('console', (m) => m.type() === 'warning' && /destroy|submit|validation|invalid|WebGPU/i.test(m.text()) && record.log.push([at(), 'warning: ' + m.text().slice(0, 600)]));
	page.on('request', (request) => {
		const { origin, pathname } = new URL(request.url());
		if (origin === new URL(server.resolvedUrls.local[0]).origin) asked.add(decodeURIComponent(pathname));
	});
	page.on('crash', () => record.log.push([at(), 'page crashed']));
	page.on('pageerror', (e) => record.log.push([at(), String(e).slice(0, 500)]));

	const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
	const ws = new WebSocket(webSocketDebuggerUrl);
	await new Promise((r) => (ws.onopen = r));
	let serial = 0;
	const waiting = new Map();
	const workers = new Map();
	const send = (method, params = {}, sessionId) =>
		new Promise((r) => {
			const id = ++serial;
			waiting.set(id, r);
			ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
		});
	const threads = new Map();
	const tasks = [], gpuTasks = [];
	/** The worker script that each thread ran. */
	const scripts = new Map();
	let traced;
	const AUTO = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true };
	ws.onmessage = ({ data }) => {
		const m = JSON.parse(data);
		if (m.id) {
			waiting.get(m.id)?.(m.result ?? {});
			waiting.delete(m.id);
		} else if (m.method === 'Target.attachedToTarget') {
			const { sessionId, targetInfo } = m.params;
			void send('Target.setAutoAttach', AUTO, sessionId);
			workers.set(sessionId, { name: targetInfo.url.split('/').pop().split('?')[0], from: at() });
			if (ALLOC && /scene\.worker|tile\.worker/.test(targetInfo.url))
				void send('HeapProfiler.startSampling', { samplingInterval: 2 ** 18, includeObjectsCollectedByMajorGC: true }, sessionId);
			if (LIVE && /scene\.worker|tile\.worker/.test(targetInfo.url))
				void send('HeapProfiler.startSampling', { samplingInterval: 2 ** 17 }, sessionId);
			if (PROFILE && /scene\.worker|tile\.worker/.test(targetInfo.url)) {
				void send('Profiler.enable', {}, sessionId);
				void send('Profiler.setSamplingInterval', { interval: 4000 }, sessionId);
				void send('Profiler.start', {}, sessionId);
			}
		} else if (m.method === 'Tracing.dataCollected') {
			for (const e of m.params.value) {
				const script = /([\w-]+\.worker)\.ts/.exec(e.args?.data?.url ?? e.args?.data?.scriptName ?? e.args?.fileName ?? '')?.[1];
				if (script && !scripts.has(`${e.pid}:${e.tid}`)) scripts.set(`${e.pid}:${e.tid}`, script);
				if (e.name === 'thread_name') threads.set(`${e.pid}:${e.tid}`, e.args.name);
				else if (TASKS === 'gpu' && e.dur >= 100000 && /gpu/.test(e.cat)) gpuTasks.push({ name: e.name, thread: `${e.pid}:${e.tid}`, ts: e.ts, ms: e.dur / 1000, args: e.args });
				else if (e.dur >= 1000 && /^(RunTask|MajorGC|MinorGC)$/.test(e.name))
					tasks.push({ name: e.name, thread: `${e.pid}:${e.tid}`, ts: e.ts, ms: e.dur / 1000 });
			}
		} else if (m.method === 'Tracing.tracingComplete') traced();
		else if (m.method === 'Target.detachedFromTarget') workers.delete(m.params.sessionId);
	};

	await page.goto(server.resolvedUrls.local[0] + 'tests/e2e/g4-stage-6b/mounted.html?backend=webgpu');
	await page.waitForFunction(() => window.g4Exhibition?.load, null, { timeout: 60000 });
	/** What the run is made on, as the page itself finds it. */
	const here = {
		browser: browser.version(), node: process.version, os: release(), memory: totalmem(), cores: cpus().length,
		power: process.platform === 'darwin' ? execFileSync('pmset', ['-g', 'batt']).toString().split('\n')[0].trim() : null,
		...(await page.evaluate(async () => {
			const adapter = await navigator.gpu?.requestAdapter();
			const { vendor, architecture, device, description } = adapter?.info ?? {};
			const limits = {};
			for (const name in adapter?.limits ?? {}) limits[name] = adapter.limits[name];
			return {
				adapter: adapter && { vendor, architecture, device, description, features: [...adapter.features].sort(), limits },
				screen: [innerWidth, innerHeight, devicePixelRatio], threads: navigator.hardwareConcurrency, deviceMemory: navigator.deviceMemory ?? null, isolated: crossOriginIsolated,
			};
		})),
	};
	if (PLAN) {
		console.log(JSON.stringify(here));
		throw 'planned';
	}
	const { targetInfos } = await send('Target.getTargets');
	const target = targetInfos.find((t) => t.type === 'page' && /mounted/.test(t.url));
	const { sessionId: root } = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
	await send('Target.setAutoAttach', AUTO, root);
	if (TASKS) {
		const includedCategories = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8', '__metadata', ...(TASKS === 'gpu' ? ['gpu', 'gpu.dawn', 'disabled-by-default-gpu.dawn', 'toplevel'] : [])];
		await send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { recordMode: 'recordAsMuchAsPossible', excludedCategories: ['*'], includedCategories } });
	}
	if (PROFILE) {
		await send('Profiler.enable', {}, root);
		await send('Profiler.setSamplingInterval', { interval: 4000 }, root);
		await send('Profiler.start', {}, root);
		record.pageFrom = at();
	}

	/** A worker that ends takes its samples along, so those of the tile workers are fetched as they go. */
	if (PROFILE)
		setInterval(() => {
			for (const [id, w] of workers) {
				if (!/tile\.worker/.test(w.name)) continue;
				const from = w.since ?? w.from;
				w.since = at();
				void send('Profiler.stop', {}, id).then((held) => {
					if (held?.profile) writeFileSync(`${dir}/tile-${id.slice(0, 4)}-${Math.round(10 * from)}.cpuprofile`, JSON.stringify({ ...held.profile, attached: from }));
				});
				void send('Profiler.start', {}, id);
			}
		}, 2000).unref();

	const read = (which) =>
		page.evaluate((k) => {
			const v = window.__biskiqWorldQualification?.[k]?.snapshot();
			if (!v) return null;
			const g = v.g3 ?? {};
			return {
				epoch: v.epochKey,
				d1: v.skylight?.bounce?.fine ?? 0,
				gen: v.caustic?.generationId?.split('/').pop() ?? null,
				generation: v.caustic?.generationId ?? null,
				canvasId: g.canvasId ?? null,
				version: g.caustic?.version ?? null,
				presented: g.presented ?? null,
				viewFailure: g.viewFailure ?? null,
				wrong: g.wrongEpochPresentations ?? 0,
				status: v.caustic?.lastStatus ?? null,
				reason: v.caustic?.lastReason ?? null,
				starts: v.caustic?.starts ?? 0,
				/** How the last update used the light it had kept, and why not when it did not. */
				kept: [v.caustic?.lastReport?.lifecycle?.relight?.outcome, v.caustic?.lastReport?.lifecycle?.relight?.missReason, ...(v.caustic?.lastReport?.labels ?? []).filter((label) => label.startsWith('relight'))].filter(Boolean).join(' '),
				running: v.caustic?.running ?? false,
				shown: g.shown ?? false,
				spp: g.last?.spp ?? 0,
				published: g.published ?? 0,
				finals: g.finals ?? 0,
				/** Whether the light says how accurate it is. */
				terminal: !!v.caustic?.lastReport?.terminal,
				taken: v.optical?.worldsTaken ?? 0,
				tracer: (g.last?.labels ?? []).filter((label) => label.startsWith('gpu-view')).join(),
			};
		}, which);
	/** What the settled light says of its own accuracy: aims met and missed, and thinly sampled objects. */
	const accuracy = (which) =>
		page.evaluate((k) => {
			const v = window.__biskiqWorldQualification?.[k]?.snapshot();
			const r = v?.caustic?.lastReport;
			if (!r) return null;
			return {
				/** What the worker did on the device of the Canvas, and how long its slot was held. */
				device: v.device ?? null,
				coordinator: v.coordinator ?? null,
				/** How many tiles were cleaned for the screen, and why the last one was not. */
				denoiser: v.g3?.denoiser ?? null,
				groups: r.terminal?.groups,
				/** What the report says of itself once its light was drawn, or was refused. */
				told: { accuracy: r.accuracy ?? null, coverage: r.coverage ?? null, transportElision: r.transportElision ?? null, gathered: r.gathered, planar: r.planar, generation: v.caustic?.generationId ?? null, drawn: v.g3?.drawnCaustic ?? null, wrongEpochDraws: v.g3?.wrongEpochPresentations ?? null },
				fieldNoise: r.terminal?.fieldNoise,
				/** What each phase of the last solve took. */
				timingsMs: r.timingsMs,
				milestones: r.milestones,
				casters: r.terminal?.casters?.filter((caster) => caster.sparse),
				dark: r.terminal?.casters?.filter((caster) => caster.darkBelow),
				casterCount: r.terminal?.casters?.length,
				sources: r.allocation?.sources?.map((source) => ({
					...source,
					perObjective: undefined,
					unresolvedFlags: source.unresolvedFlags?.slice(0, 12),
					planReasons: source.planReasons?.slice(0, 12),
					flags: source.unresolvedFlags?.length,
				})),
				/** Noise of one root by source, and their light multiplied, as the pilots of the design had them. */
				fieldPilot: r.allocation?.fieldPilot ?? null,
				labels: r.labels,
				flux: r.variability?.perSource,
				cells: { largestM: r.cellSizeM, count: r.memory?.receiverLeaves, coarserAreas: r.coarserAreas },
			};
		}, which);
	const pose = (name) =>
		page.evaluate(
			([name, shift]) => {
				const { pose } = (window.g4Exhibition.setNamedPose(name), window.g4Exhibition.info());
				const [x, y, z] = pose.eye;
				if (shift) window.g4Exhibition.setPose({ ...pose, eye: [x + shift, y, z] });
			},
			[name, REFERENCE ? 1e-5 : 0],
		);
	if (process.env.BUDGET) await page.evaluate((budget) => (window.__biskiqCausticBudget = budget), JSON.parse(process.env.BUDGET));
	if (TRACER) await page.evaluate((tracer) => (window.__biskiqG3Tracer = tracer), TRACER);
	if (REFERENCE) await page.evaluate(() => (window.__biskiqG3Passes = [16, 64, 256]));
	const heap = async (label) => {
		const mb = (v) => Math.round((v ?? 0) / 2 ** 20);
		const rows = [];
		for (const [id, w] of workers) {
			const h = await Promise.race([send('Runtime.getHeapUsage', {}, id), new Promise((r) => setTimeout(() => r(null), 3000))]);
			rows.push({ name: w.name, ...(h ? { used: mb(h.usedSize), total: mb(h.totalSize), buffers: mb(h.backingStorageSize) } : { late: true }) });
		}
		record.memory.push({ at: at(), label, rows });
	};
	if (HEAP) {
		record.heap = [];
		const one = async (name, id) => {
			const h = await Promise.race([send('Runtime.getHeapUsage', {}, id), new Promise((r) => setTimeout(() => r(null), 900))]);
			return [name, ...(h ? [h.usedSize, h.totalSize, h.backingStorageSize].map((v) => Math.round((v ?? 0) / 2 ** 20)) : [null, null, null])];
		};
		setInterval(async () => {
			const time = at();
			const rows = await Promise.all([one('page', root), ...[...workers].map(([id, w]) => one(w.name, id))]);
			record.heap.push([time, ...rows]);
			for (const [i, [id, w]] of [...workers].entries()) {
				const used = rows[i + 1]?.[1] ?? 0;
				if (!LIVE || used < (w.written ?? 0) + +LIVE) continue;
				w.written = used;
				void send('HeapProfiler.getSamplingProfile', {}, id).then((held) => {
					if (held?.profile) writeFileSync(`${dir}/${w.name.split('.')[0]}-${id.slice(0, 4)}-${Math.round(time)}s-${used}MB.live.json`, JSON.stringify(held.profile));
				});
			}
		}, 1000).unref();
	}
	if (DRAWS)
		await page.evaluate(() => {
			const log = (window.drawLog = []);
			let last = '';
			let frame = 0;
			const tick = () => {
				frame++;
				for (const surface of ['stage', 'preview']) {
					const v = window.__biskiqWorldQualification?.[surface]?.snapshot();
					if (!v?.g3) continue;
					const c = v.caustic ?? {};
					const now = {
						surface,
						epoch: v.epochKey,
						drawn: v.g3.drawnCaustic,
						drawnEpoch: v.g3.shownEpoch,
						spp: v.g3.shown ? (v.g3.last?.spp ?? 0) : 0,
						version: v.g3.caustic?.version ?? null,
						navigation: v.causticNavigation?.generationId ?? null,
						wrongEpochDraws: v.g3.wrongEpochPresentations,
						ghosts: v.g3.caustic?.ghostFrames,
						generation: c.generationId ?? null,
						status: c.lastStatus ?? null,
						reason: c.lastReason ?? null,
						running: c.running ?? false,
						starts: c.starts ?? 0,
						milestones: c.ws6Milestones ?? 0,
						releases: [c.releaseRequests, c.acknowledgedReleases, c.pendingReleases],
					};
					const key = JSON.stringify(now);
					if (key === last) continue;
					last = key;
					log.push({ ms: Math.round(performance.now()), frame, ...now });
				}
				requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		});
	const draws = [];
	/** What the worker that solves holds of finished and unfinished light. */
	const holds = async () => {
		for (const [id, w] of workers) {
			if (!/scene\.worker/.test(w.name)) continue;
			const { result } = await send('Runtime.evaluate', { returnByValue: true, expression: 'globalThis.__generations && ({ generations: __generations.stats(), continuations: __continuations.size, owners: __capacity.stats().owners, capacity: { ...__capacity.stats(), owners: undefined }, broken: globalThis.__broken === true })' }, id);
			if (result?.value) return result.value;
		}
		return null;
	};
	/** What the GPU stages of the worker that solves have counted so far. */
	const stages = async () => {
		for (const [id, w] of workers) {
			if (!/scene\.worker/.test(w.name)) continue;
			const { result } = await send('Runtime.evaluate', { returnByValue: true, expression: '({ mode: globalThis.__biskiqG4Mode ?? null, stages: globalThis.__gpuPhotons?.residentStatus?.() ?? null, maps: structuredClone(globalThis.__maps ?? null), rays: globalThis.__gpuRays?.status().cast ?? null, onDevice: globalThis.__gpuRays?.status().display ?? null, exchange: structuredClone(globalThis.__exchange ?? null), solves: structuredClone(globalThis.__solves ?? null), freshened: globalThis.__freshened ?? 0, forgotten: globalThis.__forgotten ?? null, spans: structuredClone(globalThis.__spans ?? null), peak: globalThis.__peak ?? null, capacity: globalThis.__capacity?.stats() ?? null })' }, id);
			if (result?.value) return result.value;
		}
		return null;
	};
	const raw = [];
	/** Which accuracy aims the finished light met and missed, and what is thinly sampled or dark. */
	const terminalOf = (own) => own?.groups && { groups: own.groups, fieldNoise: own.fieldNoise, sparse: own.casters, dark: own.dark, casterCount: own.casterCount };
	const gpuLog = async () => {
		for (const [id, w] of workers) {
			if (!/scene\.worker/.test(w.name)) continue;
			const { result } = await send('Runtime.evaluate', { returnByValue: true, expression: 'globalThis.__gpuLog && ({ origin: performance.timeOrigin, log: __gpuLog })' }, id);
			if (result?.value) return result.value;
		}
		return null;
	};
	if (FRAMES)
		await page.evaluate(() => {
			const canvas = document.body.appendChild(document.createElement('canvas'));
			canvas.width = canvas.height = 256;
			canvas.style.cssText = 'position:fixed;right:0;bottom:0;z-index:99';
			const gl = canvas.getContext('webgl2');
			const gaps = (window.frameGaps = []);
			let last = performance.now();
			const tick = (now) => {
				gaps.push(now - last);
				last = now;
				gl.clearColor((now / 1000) % 1, 0, 0, 1);
				gl.clear(gl.COLOR_BUFFER_BIT);
				requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		});
	await page.evaluate((preview) => (window.edit = (options) => window.g4Exhibition.load({ ...options, preview })), SURFACE === 'preview');
	const start = { gallery: null };
	const inHall = JSON.parse(process.env.LOAD ?? '{}').variant === 'hall';
	const moves = {
		move: { id: inHall ? 'hall-column-0' : 'gallery-bench-centre', by: [0.5, 0, 0] },
		moveglass: { id: inHall ? 'hall-orb' : 'exhibit-glass-orb', by: [0.1, 0, 0] },
	};
	moves.movedim = moves.move;
	async function step(name) {
		const which = name.startsWith('preview') || (SURFACE === 'preview' && name !== 'stage') ? 'preview' : 'stage';
		const before = await read(which);
		const from = at();
		start.t = from;
		// `previewcold` starts in the detached Preview, before anything has been solved.
		if (name === 'cold' || name === 'previewcold') {
			await page.evaluate(([options, turn]) => {
				window.g4Exhibition.setTurn(turn);
				window.world = options;
				return window.g4Exhibition.load({ revisionId: 'g4-stage-6b-1', preview: turn === 'preview', ...options });
			}, [JSON.parse(process.env.LOAD ?? '{}'), which]);
			await pose(POSE);
		} else if (name === 'preview' || name === 'stage') await page.evaluate((t) => window.g4Exhibition.setTurn(t), which);
		else if (name === 'camera') await pose(CAMERA);
		else if (name === 'cpu' || name === 'gpu')
			// The same world and view (10 µm away) from the other tracer.
			await page.evaluate((tracer) => {
				window.__biskiqG3Tracer = tracer;
				const { pose } = window.g4Exhibition.info();
				const [x, y, z] = pose.eye;
				window.g4Exhibition.setPose({ ...pose, eye: [x + 1e-5, y, z] });
			}, name);
		else if (name === 'relight')
			await page.evaluate((lampGain) => window.edit({ ...window.world, revisionId: 'g4-stage-6b-4', lampGain, edit: true }), Number(process.env.LAMP ?? 0.5));
		else if (name === 'sky')
			await page.evaluate(() => window.edit({ ...window.world, revisionId: 'g4-stage-6b-7', skyGain: 1.5, edit: true }));
		else if (name === 'hour')
			await page.evaluate((hour) => window.edit({ ...window.world, revisionId: 'g4-stage-6b-5', localHour: hour, edit: true }), Number(process.env.HOUR ?? 11));
		else if (['move', 'moveglass', 'movedim', 'undo'].includes(name))
			await page.evaluate(
				([name, moved]) => window.edit({ ...window.world, revisionId: `g4-stage-6b-${name}`, edit: true, ...(moved ? { moved } : {}), ...(name === 'movedim' ? { lampGain: 0.5 } : {}) }),
				[name, moves[name]],
			);
		else if (name === 'lose' || name === 'losemid') {
			// The GPU process dies: every device is lost, at rest or in the middle of a solve.
			if (name === 'losemid') {
				const { id, by } = moves.move;
				await page.evaluate((moved) => window.edit({ ...window.world, revisionId: 'g4-stage-6b-losemid', edit: true, moved }), { id, by: by.map((d) => 2 * d) });
				await page.waitForTimeout(+(process.env.AFTER ?? 6) * 1000);
			}
			await send('Browser.crashGpuProcess');
		}
		else if (name === 'supersede') {
			// A second edit comes while the solve of the first is under way; only its light may be shown.
			await page.evaluate((moved) => window.edit({ ...window.world, revisionId: 'g4-stage-6b-superseded', edit: true, moved }), moves.move);
			await page.waitForTimeout(+(process.env.AFTER ?? 6) * 1000);
			await page.evaluate((lampGain) => window.edit({ ...window.world, revisionId: 'g4-stage-6b-superseding', lampGain, edit: true }), 0.5);
		}
		else if (name === 'supersedelook') {
			// Moved the other way, so that it is new light also after `move`.
			const { id, by } = moves.move;
			await page.evaluate((moved) => window.edit({ ...window.world, revisionId: 'g4-stage-6b-superseded', edit: true, moved }), { id, by: by.map((d) => -d) });
			for (let s = null; !(s?.running && s.gen && s.gen !== before?.gen && s.shown); s = await read(which)) {
				if (at() - from > +LIMIT) throw new Error('No first look to supersede.');
				await page.waitForTimeout(30);
			}
			await page.evaluate((lampGain) => window.edit({ ...window.world, revisionId: 'g4-stage-6b-superseding', lampGain, edit: true }), 0.5);
		}
		else if (name === 'replace')
			await page.evaluate(() => window.edit({ ...window.world, revisionId: 'g4-stage-6b-6', skyGain: 1.5 }));
		else throw new Error(`Unknown step ${name}.`);
		const clocks = { name, from, index: record.steps.length };
		let seen = '';
		/** When it last had something to wait for. */
		let idle = at();
		let fresh = !before;
		for (;;) {
			const s = await read(which);
			const key = JSON.stringify(s);
			if (s && key !== seen) {
				seen = key;
				const time = at();
				const elapsed = +(time - from).toFixed(2);
				const measured = measureStep(name, before, s);
				record.events.push({ at: time, step: name, ...s });
				if (measured.failure && !(FAULT && /^worker-/.test(measured.failure))) {
					clocks.fallback = measured.failure;
					if (!allowFallback || measured.failure === 'wrong-epoch') break;
				}
				if (!fresh && (!s.shown || s.epoch !== before.epoch || s.canvasId !== before.canvasId ||
					s.published !== before.published || s.generation !== before.generation)) fresh = true;
				if (fresh) {
					if (measured.first) clocks.first ??= elapsed;
					if (measured.traced) clocks.traced ??= elapsed;
					if (measured.lit && clocks.lit === undefined) {
						clocks.lit = elapsed;
						clocks.litPass = s.presented;
					}
					if (measured.settled) {
						clocks.settled = elapsed;
						clocks.finalPass = s.presented;
					}
					if (!quick) {
						const file = `${String(record.pictures.length).padStart(3, '0')}-${name}.png`;
						await page.screenshot({ path: `${dir}/${file}`, clip: { x: which === 'stage' ? 0 : 960, y: 0, width: 960, height: 600 } });
						record.pictures.push({ file, at: time, index: clocks.index, step: name, gen: s.gen, shown: s.shown, spp: s.shown ? s.spp : 0, current: measured.traced, settled: measured.settled });
						if (measured.settled) clocks.finalPicture = file;
					}
					if (elapsed === clocks.lit && !quick) await heap(`${name}:lit`);
					if (measured.settled || (SETTLE === '0' && measured.lit)) break;
				}
			}
			const refused = seen && /withheld|failed/.test(seen) && !JSON.parse(seen).running;
			if (!refused) idle = at();
			if (at() - from > +LIMIT || at() - idle > 8) {
				if (refused) clocks.refused = JSON.parse(seen).reason;
				clocks.limit = true;
				break;
			}
			await page.waitForTimeout(150);
		}
		const failure = (clocks.fallback && !allowFallback) || clocks.fallback === 'wrong-epoch' || clocks.limit;
		if (failure) process.exitCode = 1;
		if (FRAMES && !failure) {
			const gaps = (await page.evaluate(() => window.frameGaps.splice(0))).sort((a, b) => a - b);
			const at = (share) => +gaps[Math.min(gaps.length - 1, Math.floor(share * gaps.length))].toFixed(1);
			clocks.frames = { count: gaps.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), most: at(1) };
		}
		clocks.accuracy = await accuracy(which);
		raw.push({ step: name, clocks: { first: clocks.first, traced: clocks.traced, lit: clocks.lit, settled: clocks.settled, refused: clocks.refused, fallback: clocks.fallback }, flux: clocks.accuracy?.flux, fieldNoise: clocks.accuracy?.fieldNoise, fieldPilot: clocks.accuracy?.fieldPilot, terminal: terminalOf(clocks.accuracy), told: clocks.accuracy?.told, timingsMs: clocks.accuracy?.timingsMs, labels: clocks.accuracy?.labels, cells: clocks.accuracy?.cells, ...(await stages()) });
		writeFileSync(`${dir}/arm.json`, JSON.stringify({ ...settings, here, round: ROUND ?? null, began, complete: !process.exitCode && raw.length === STEPS.split(',').length && (REPAIR !== 'off' || forgotten.size === FORGET.length), forgets: [...forgotten], loaded: loaded(), raw }, null, 1));
		if (DRAWS) {
			await page.waitForTimeout(1000);
			draws.push({ step: name, holds: await holds(), log: await page.evaluate(() => window.drawLog.splice(0)) });
			writeFileSync(`${dir}/draws.json`, JSON.stringify(draws, null, 1));
			if (GPULOG) writeFileSync(`${dir}/gpu.json`, JSON.stringify(await gpuLog()));
			if (PARENTS)
				for (const [id, w] of workers) {
					if (!/scene\.worker/.test(w.name)) continue;
					const { result } = await send('Runtime.evaluate', { returnByValue: true, expression: 'globalThis.__parentsLog && ({ log: __parentsLog, readers: __parentReaders })' }, id);
					if (result?.value) writeFileSync(`${dir}/parents.json`, JSON.stringify(result.value, null, 1));
				}
		}
		record.steps.push(clocks);
		console.log(JSON.stringify({ ...clocks, accuracy: undefined }));
	}
	for (const name of STEPS.split(',')) {
		await step(name);
		if (process.exitCode) break;
	}
	if (CAPTURE) {
		await Promise.race([captured.promise, new Promise((_, reject) => setTimeout(() => reject(new Error('Nothing was captured.')), 30000))]);
		record.captures = captures;
	}
	if (DIGEST) {
		const until = Date.now() + 60000;
		while (Date.now() < until && !(digests.length && digests.every((own) => own?.done || own?.failed))) await new Promise((resolve) => setTimeout(resolve, 200));
		writeFileSync(`${dir}/digest.json`, JSON.stringify(digests, null, 1));
		if (digests.length < record.steps.length || !digests.every((own) => own?.done)) throw new Error('Not every finished solve has its digest.');
	}
	record.privateDevices = await page.evaluate(() => window.privateDevices);
	await heap('end');
	if (TASKS) {
		const done = new Promise((resolve) => (traced = resolve));
		await send('Tracing.end');
		await done;
		const long = tasks
			.filter((t) => t.name === 'RunTask' && t.ms >= 16)
			.map((t) => {
				const inside = tasks.filter((g) => g.name !== 'RunTask' && g.thread === t.thread && g.ts >= t.ts && g.ts < t.ts + 1000 * t.ms);
				return { ...t, thread: threads.get(t.thread) ?? t.thread, id: t.thread, script: scripts.get(t.thread) ?? null, gc: inside.reduce((sum, g) => sum + g.ms, 0) };
			});
		writeFileSync(`${dir}/tasks.json`, JSON.stringify(long));
		if (TASKS === 'gpu') writeFileSync(`${dir}/gpu-tasks.json`, JSON.stringify(gpuTasks.map((t) => ({ ...t, thread: threads.get(t.thread) ?? t.thread }))));
		console.log('tasks over 32 ms', JSON.stringify(Object.entries(Object.groupBy(long.filter((t) => t.ms > 32), (t) => t.thread)).map(([k, v]) => [k, v.length, Math.round(Math.max(...v.map((t) => t.ms)))])));
	}
	if (ALLOC) {
		let n = 0;
		for (const [id, w] of workers) {
			if (!/scene\.worker|tile\.worker/.test(w.name)) continue;
			const { profile } = await send('HeapProfiler.stopSampling', {}, id);
			if (profile) writeFileSync(`${dir}/${w.name.split('.')[0]}-${n++}.heapprofile`, JSON.stringify(profile));
		}
	}
	if (PROFILE) {
		let n = 0;
		const { profile } = await send('Profiler.stop', {}, root);
		if (profile) writeFileSync(`${dir}/page.cpuprofile`, JSON.stringify({ ...profile, attached: record.pageFrom }));
		for (const [id, w] of workers) {
			if (!/scene\.worker|tile\.worker/.test(w.name)) continue;
			const { profile } = await send('Profiler.stop', {}, id);
			if (profile) writeFileSync(`${dir}/${w.name.split('.')[0]}-${n++}.cpuprofile`, JSON.stringify({ ...profile, attached: w.since ?? w.from }));
		}
	}
} catch (error) {
	if (error !== 'planned') throw error;
} finally {
	record.load.push(loadavg());
	if (!PLAN) writeFileSync(`${dir}/timeline.json`, JSON.stringify(record, null, 1));
	if (record.log.length) console.log('errors', JSON.stringify(record.log.slice(0, 40)));
	await browser.close();
	await server.close();
}
