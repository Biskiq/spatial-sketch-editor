// How the mounted editor answers a hand while its light is solved: real pointer input on the Stage and
// on the detached Preview, during a cold solve, while an object is dragged, while the view is turned
// after that, when an edit is taken back and when the view changes.
//
//   OUT=<folder> [ED=<editor of another checkout>] [G4=off] [LIVE=off|alternate] [PACER=off] [ORPHANS=held] [WORLD=gallery|hall]
//   [AHEAD=off: a settled solve traces nothing before its plan, for an editor from before a base was shown ahead]
//   [STEPS=cold,edit,orbit,reverse,preview,stage,cancel] [SETTLE=cold,orbit,…] [SECONDS=8] [BURST=<ms moving>,<ms resting>]
//   [LIMIT=150] [GPU=1] [PROFILE=1] [HEAPS=1] [RAW=1] node responsive.mjs <tag>
//
// What is told of a hand is `input → done`: from the event of the pointer to when the GPU is done with
// the first frame that was drawn from the place which that event asked for, on the surface that it was
// made on. Of an edit it is the first frame of the World which that edit made. `edit` only edits and
// `orbit` only turns the view, right after the last edit. Light is `lit` and `settled` by what was
// drawn: a pass of this World with its caustic light, and its final pass with terminal evidence.
//
// `publish` edits and turns the view from then on until the settled light of that edit is drawn, so that
// the hand is on the page while light is first shown and while it is refined. `published` says which of
// those the hand was moving at.
//
// `CANCEL=plan|admitted|admit|trace|final`: `cancel` stops each solve in that state of extending a base that
// is shown. `admitted` is the extension admitted and none of its trace asked of the GPU; `admit` is the count
// of its scores, with that trace in flight. Each trial also follows what the stopped solve still held until
// none is charged to it, and looks for light of the left World installed after the page had left it.
//
// `cancel` stops a solve at different times and tells how long after that its worker had let go of its
// scratch, by the worker's own clock.
//
// `G4=off` is the same editor without focused light, for the 10% rule; `LIVE=off` only without the
// caustic light that is found while the settled one is on its way. `GPU=1` puts the GPU's own clocks
// around every pass. Without it no time on the GPU is told: the page hears that work is done only when
// it gets to it. `PROFILE=1` tells what the page's thread did during input, and `HEAPS=1` what each
// thread holds; both slow the page, so that their latencies are not to be told. Runs on a busy machine
// say so in `load`, and prove nothing.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';
import { watchHeaps } from './heaps.mjs';

const own = fileURLToPath(new URL('../../../..', import.meta.url)).replace(/\/$/, '');
const { OUT, ED = own, G4 = 'on', LIVE = 'on', WORLD = 'gallery', STEPS = 'cold,edit,orbit,reverse,preview,stage', SETTLE = STEPS.replace('edit,', ''), SECONDS = '8', LIMIT = '150', BURST = '3500,500', RAW, HEAPS, GPU, PROFILE, TRIALS = '10', CANCEL } = process.env;
const [tag] = process.argv.slice(2);
const [MOVE, REST] = BURST.split(',').map(Number);
if (!OUT || !tag) throw new Error('OUT and a tag are needed.');
mkdirSync(OUT, { recursive: true });
const git = (...args) => execFileSync('git', ['-C', ED, ...args]).toString().trim();
const req = createRequire(ED + '/package.json');
const { createServer } = await import(req.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));
const { chromium } = req('playwright');

/** Changes one place of one module, or says that it is not there any more; an arm from before `since` may lack it. */
const changed = (name, wanted, file, at, to, since = false) => ({
	name,
	enforce: 'pre',
	transform(code, id) {
		if (!wanted || !id.split('?')[0].endsWith(file)) return;
		if (since && !code.includes(at)) return;
		if (code.split(at).length !== 2) throw new Error(`${file} no longer reads "${at}" once.`);
		return code.replace(at, () => to);
	},
});
const focused = 'optical && !caustic && optical.caustic && optical.dependencyKey';
const held = 'for (let i = 0; i < 12000 && !halted(); i++) await new Promise((done) => setTimeout(done, 10));';
const inState = (state, at, to) => changed(`state-${state}`, CANCEL === state, '/g4/ws6-caustic-continuation.ts', at, to);
const plugins = [
	inState('plan', 'observers.beginLook(look.plan);', `observers.beginLook(look.plan); console.log('cp09c-state:plan'); ${held}`),
	inState('admitted', 'const whole = ws6ExtendedPlan(plan!);', `console.log('cp09c-state:admitted'); ${held} const whole = ws6ExtendedPlan(plan!);`),
	inState('admit', 'const { counts, scratch } = scoredRootsBytes(scoring.table, plan!.replicateCount);', `console.log('cp09c-state:admit'); ${held} const { counts, scratch } = scoredRootsBytes(scoring.table, plan!.replicateCount);`),
	inState('trace', 'const res: Traced | null = await traceOf(session)({', `if (firstOrdinal > 0) console.log('cp09c-state:trace');\n\t\t\t\t\tconst res: Traced | null = await traceOf(session)({`),
	inState('final', 'const outcome = await executeStep(!stepInput.finalSeal);', `if (stepInput.finalSeal) console.log('cp09c-state:final'); const outcome = await executeStep(!stepInput.finalSeal); if (stepInput.finalSeal) console.log('cp09c-left:final:' + outcome.status);`),
	changed('state-left', Boolean(CANCEL), '/g4/ws6-caustic-continuation.ts', "labels.add('ws6-base-extended');", "labels.add('ws6-base-extended'); console.log('cp09c-left:plan'); console.log('cp09c-left:admitted'); console.log('cp09c-left:admit');", true),
	changed('without-focused-light', G4 === 'off', '/skylight/world-skylight.svelte.ts', focused, `false && ${focused}`),
	changed('without-live-caustics', LIVE === 'off', '/live-light/stage.ts', 'if (!view || !caustics.any()) {', 'if (!view || view) {'),
	// Every second frame of a view that turns shows the caustic light of the frame before it.
	changed('alternate-live-caustics', LIVE === 'alternate', '/live-light/stage.ts', 'const size = caustics.fit(view);', `
		const turned = Array.from(view.full).join();
		const own = (globalThis.__alternate ??= { view: turned, left: false });
		const moves = own.view !== turned;
		own.view = turned;
		// An edit is followed in every frame, and a view that rests is shown as it is.
		own.left = !ahead && showing && moves && caustics.frames() > 0 && !own.left;
		if (own.left) {
			invalidate();
			return;
		}
		const size = caustics.fit(view);`),
	// Every tick of the page draws, however many frames the GPU has not drawn yet.
	changed('unpaced-frames', process.env.PACER === 'off', '/renderer-generation.ts', 'target.setAnimationLoop(pacer.pace(loop));', 'target.setAnimationLoop(loop);'),
	// Work of the worker that nobody waits for any more waits for the hand to rest.
	changed('held-orphans', process.env.ORPHANS === 'held', '/optics/client.ts', "?? 'coarse';", "?? 'refinement';"),
	changed('no-ahead', process.env.AHEAD === 'off', '/g4/ws6-caustic-continuation.ts', 'if (next && !relightMode) traceAhead(', 'if (next && !next) traceAhead('),
	changed('told-live-caustics', true, '/live-light/stage.ts', 'const { shown } = caustics.encode(encoder, view);', `const { shown } = caustics.encode(encoder, view);
		if (!ahead) globalThis.__thrownFor = { at: performance.now(), view };`),
	changed('told-live-frames', true, '/live-light/stage.ts', '			unsent = false;\n		},\n		/** Whether what is on screen', `			unsent = false;
			const thrown = globalThis.__thrownFor;
			if (live && view && thrown && showing) {
				const turn = (v) => Math.atan2(-v.world[8], -v.world[10]);
				globalThis.seen?.thrown.push({ at: performance.now(), age: performance.now() - thrown.at, off: Math.hypot(...view.eye.map((v, k) => v - thrown.view.eye[k])), turn: turn(view) - turn(thrown.view), frames: live.caustics.frames() });
			}
		},
		/** Whether what is on screen`),
	changed('told-slots', true, '/optics/client.ts', 'const workerGroup = (submit: () => void) => gpuGroup(submit, servedNow);', `const workerGroup = (submit: () => void) => gpuGroup(() => {
		globalThis.seen?.slots.push({ at: performance.now(), served: [...serving].map(({ purpose }) => purpose), cooling: coordinator?.stats().inNavigationCooldown });
		submit();
	}, servedNow);`, true),
];
const server = await createServer({
	root: ED,
	plugins,
	configFile: ED + '/tests/e2e/g4-stage-6b/vite.config.ts',
	server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
	logLevel: 'error',
});
await server.listen();
const PORT = 9300 + (process.pid % 600);
const browser = await chromium.launch({
	args: [...(HEAPS ? [`--remote-debugging-port=${PORT}`] : []), '--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
const out = {
	tag, G4, LIVE, WORLD, gpu: !!GPU, profile: !!PROFILE, sha: git('rev-parse', 'HEAD'), dirty: git('status', '--short', '--', 'src') !== '',
	browser: browser.version(), load: [loadavg()], steps: [], errors: [],
};
const save = () => writeFileSync(`${OUT}/${tag}.json`, JSON.stringify(out, null, '\t'));

/** Runs in the page before anything else: what is asked of the GPU, when it is done, and what was drawn. */
function watch({ timed, off }) {
	const seen = (window.seen = { inputs: [], edits: [], frames: [], work: [], gaps: [], light: [], passes: [], slots: [], thrown: [], probeMs: 0 });
	Error.stackTraceLimit = 40;
	let [drawn, last] = [null, 0];
	const raf = window.requestAnimationFrame.bind(window);
	const beat = (now) => {
		if (last) seen.gaps.push([now, now - last]);
		last = now;
		raf(beat);
	};
	raf(beat);
	const worldOf = (which) => window.__biskiqWorldQualification?.[which]?.snapshot() ?? null;

	const { getCurrentTexture } = GPUCanvasContext.prototype;
	GPUCanvasContext.prototype.getCurrentTexture = function () {
		const before = performance.now();
		const which = this.canvas.closest?.('[data-pane]')?.dataset.pane ?? null;
		if (which && !drawn) {
			const view = window.__biskiqCanvasView?.(which);
			drawn = { which, eye: view?.position ?? null, epoch: worldOf(which)?.epochKey ?? null };
		}
		seen.probeMs += performance.now() - before;
		return getCurrentTexture.call(this);
	};

	/** Passes get two clocks each, from sets that are read once all that used them has been sent. */
	const passesOf = new WeakMap();
	const clocks = new Map();
	const COUNT = 2048;
	if (timed) {
		const { requestDevice } = GPUAdapter.prototype;
		GPUAdapter.prototype.requestDevice = async function (wanted = {}) {
			if (!this.features.has('timestamp-query')) throw new Error('This GPU has no clocks.');
			const features = new Set([...(wanted.requiredFeatures ?? []), 'timestamp-query']);
			return requestDevice.call(this, { ...wanted, requiredFeatures: [...features] });
		};
		const { createCommandEncoder } = GPUDevice.prototype;
		const deviceOf = new WeakMap();
		GPUDevice.prototype.createCommandEncoder = function (...args) {
			const encoder = createCommandEncoder.apply(this, args);
			deviceOf.set(encoder, this);
			return encoder;
		};
		const openSet = (device) => ({ set: device.createQuerySet({ type: 'timestamp', count: COUNT }), used: 0, waiting: 0, closed: false, rows: [] });
		const readSet = async (device, own) => {
			const size = own.used * 8;
			if (!size) return;
			const from = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
			const to = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
			const encoder = createCommandEncoder.call(device);
			encoder.resolveQuerySet(own.set, 0, own.used, from, 0);
			encoder.copyBufferToBuffer(from, 0, to, 0, size);
			submit.call(device.queue, [encoder.finish()]);
			await to.mapAsync(GPUMapMode.READ);
			const times = new BigUint64Array(to.getMappedRange().slice(0));
			for (const { k, label, kind, at } of own.rows)
				if (times[k] && times[k + 1] >= times[k]) seen.passes.push([at, kind, label, Number(times[k]) / 1e6, Number(times[k + 1]) / 1e6]);
			for (const buffer of [from, to]) buffer.destroy();
			own.set.destroy();
		};
		window.readClocks = async () => {
			await Promise.all([...clocks].map(async ([device, own]) => {
				clocks.delete(device);
				own.closed = true;
				if (!own.waiting) await readSet(device, own);
			}));
		};
		for (const name of ['beginComputePass', 'beginRenderPass']) {
			const begin = GPUCommandEncoder.prototype[name];
			GPUCommandEncoder.prototype[name] = function (wanted = {}) {
				const device = deviceOf.get(this);
				if (!device || wanted.timestampWrites) return begin.call(this, wanted);
				let own = clocks.get(device);
				if (!own || own.used + 2 > COUNT) {
					if (own) own.closed = true;
					clocks.set(device, (own = openSet(device)));
				}
				const row = { k: own.used, label: wanted.label || name, own };
				own.used += 2;
				own.waiting++;
				const mine = passesOf.get(this) ?? [];
				mine.push(row);
				passesOf.set(this, mine);
				return begin.call(this, { ...wanted, timestampWrites: { querySet: own.set, beginningOfPassWriteIndex: row.k, endOfPassWriteIndex: row.k + 1 } });
			};
		}
		const { finish } = GPUCommandEncoder.prototype;
		GPUCommandEncoder.prototype.finish = function (...args) {
			const commands = finish.apply(this, args);
			if (passesOf.has(this)) passesOf.set(commands, passesOf.get(this));
			return commands;
		};
		window.sentClocks = (queueDevice, commands, kind, at) => {
			for (const command of commands)
				for (const { k, label, own } of passesOf.get(command) ?? []) {
					own.rows.push({ k, label, kind, at });
					if (--own.waiting === 0 && own.closed) void readSet(queueDevice, own);
				}
		};
		const queues = new WeakMap();
		const { queue } = Object.getOwnPropertyDescriptors(GPUDevice.prototype);
		Object.defineProperty(GPUDevice.prototype, 'queue', {
			...queue,
			get() {
				const own = queue.get.call(this);
				queues.set(own, this);
				return own;
			},
		});
		window.deviceOfQueue = (own) => queues.get(own);
	}

	const { submit } = GPUQueue.prototype;
	GPUQueue.prototype.submit = function (commands) {
		const own = [...commands];
		submit.call(this, own);
		const at = performance.now();
		// By who sends it: a frame that is made up for is drawn outside the turn of the screen.
		const stack = drawn ? '' : new Error().stack;
		const kind = drawn ? 'frame' : /\/optics\/device-service\.ts/.test(stack) ? 'optical' : /\/live-light\//.test(stack) ? 'live' : 'page';
		const row = { kind, at, done: null, ...drawn };
		if (drawn) seen.frames.push(row);
		drawn = null;
		seen.work.push(row);
		if (timed) window.sentClocks(window.deviceOfQueue(this), own, kind, at);
		this.onSubmittedWorkDone().then(
			() => (row.done = performance.now()),
			() => (row.done = NaN),
		);
	};

	/** What light the last draw showed: told by the stage that drew it, not by what has been solved. */
	setInterval(() => {
		for (const which of ['stage', 'preview']) {
			const before = performance.now();
			const v = worldOf(which);
			if (!v) continue;
			const [g, c] = [v.g3 ?? {}, v.caustic];
			const current = !!g.shown && g.shownEpoch === v.epochKey;
			const report = c?.lastReport;
			const final = current && !!g.last?.final && g.last.spp >= 64;
			const row = {
				which,
				epoch: v.epochKey,
				generation: c?.generationId ?? null,
				lit: current && (off || !!g.drawnCaustic),
				final,
				spp: current ? (g.last?.spp ?? 0) : 0,
				terminal: off || (!!report?.terminal && !!report.accuracy && !!c.generationId && !!g.drawnCaustic && !c.running),
				reason: c?.lastReason ?? null,
				drawnAt: g.lastPresentedAt ?? null,
			};
			seen.probeMs += performance.now() - before;
			const same = seen.light.findLast((own) => own.which === which);
			const key = ({ drawnAt: _, ...rest }) => JSON.stringify(rest);
			if (!same || key(same) !== key(row)) seen.light.push({ at: performance.now(), ...row });
		}
	}, 50);
}

/**
 * Neither view of this harness has a camera of its own to drag, so a hand on one turns its eye here, and
 * says which eye it asked for. In `edit` it moves the thing, by accepted edits as fast as they are taken.
 */
function handOnView() {
	const home = {};
	let held = null;
	window.lookFrom = (which, pose) => {
		home[which] = pose;
		if (which === 'stage') window.g4Exhibition.setPose(pose);
		else window.__biskiqCanvasView('preview', { position: pose.eye, target: pose.target, fov: pose.fov });
	};
	window.editWith = (make) => (window.edits = make && { make, next: null, busy: null });
	const edit = async (own) => {
		while (own.next) {
			const { at, by } = own.next;
			own.next = null;
			const row = { input: at, from: performance.now(), taken: null, epoch: null };
			await window.g4Exhibition.load(own.make(by));
			row.taken = performance.now();
			// The World takes the source up in the turn after this one.
			await new Promise((done) => setTimeout(done));
			row.epoch = window.__biskiqWorldQualification?.stage?.snapshot()?.epochKey ?? null;
			window.seen.edits.push(row);
		}
		own.busy = null;
	};
	window.addEventListener('pointerdown', (event) => {
		const which = event.clientX < 960 ? 'stage' : 'preview';
		if (home[which]) held = { which, x: event.clientX, y: event.clientY, home: home[which] };
	}, true);
	window.addEventListener('pointerup', () => (held = null), true);
	window.addEventListener('pointermove', (event) => {
		if (!held) return;
		const input = { at: event.timeStamp, which: held.which, eye: null };
		window.seen.inputs.push(input);
		const own = window.edits;
		if (own) {
			own.next = { at: event.timeStamp, by: (event.clientX - held.x) * 0.004 };
			own.busy ??= edit(own);
			return;
		}
		const { eye, target, fov } = held.home;
		const [turn, lift] = [(event.clientX - held.x) * 0.002, (event.clientY - held.y) * 0.002];
		const [dx, dz] = [eye[0] - target[0], eye[2] - target[2]];
		const [c, s] = [Math.cos(turn), Math.sin(turn)];
		const pose = { target, fov, eye: [target[0] + c * dx - s * dz, eye[1] + lift, target[2] + s * dx + c * dz] };
		input.eye = pose.eye;
		if (held.which === 'stage') window.g4Exhibition.setPose(pose);
		else window.__biskiqCanvasView('preview', { position: pose.eye, target: pose.target, fov: pose.fov });
	}, true);
}

const quantile = (values, share) => {
	const sorted = values.toSorted((a, b) => a - b);
	return sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))].toFixed(1) : null;
};
const spread = (values) => ({
	count: values.length, p50: quantile(values, 0.5), p95: quantile(values, 0.95), p99: quantile(values, 0.99), most: quantile(values, 1),
});

const among = (spans) => (at) => spans.some(([a, b]) => at >= a && at <= b);

/** For each input the first frame that was drawn from its place or from that of a later one. */
function shownInputs(inputs, frames) {
	const shown = [];
	const asked = inputs.filter(({ eye }) => eye);
	let next = 0;
	let unmatched = 0;
	for (const frame of frames) {
		if (!frame.eye) continue;
		let found = -1;
		for (let i = asked.length - 1; i >= 0; i--) {
			const { eye, which, at } = asked[i];
			if (at > frame.at || which !== frame.which) continue;
			if (Math.hypot(...eye.map((v, k) => v - frame.eye[k])) < 1e-4) {
				found = i;
				break;
			}
		}
		if (found < 0) unmatched++;
		// Places come back when a hand turns round, but never one from before what was shown already.
		for (; next <= found; next++) shown.push({ input: asked[next].at, at: frame.at, done: frame.done, own: next === found });
	}
	return { shown, unmatched, unseen: asked.length - next };
}

/** What the GPU's clocks say of the work that was sent between these times. */
function onGpu(passes, moving) {
	const own = passes.filter(([at]) => moving(at));
	const labels = {};
	for (const [, kind, label, from, to] of own) {
		const name = `${kind}:${label.replace(/[0-9]+/g, '#').slice(0, 60)}`;
		labels[name] = (labels[name] ?? 0) + to - from;
	}
	// Passes run side by side, so what they took is the time that any of them ran.
	const busy = (rows) => {
		let [sum, until] = [0, 0];
		for (const [, , , from, to] of rows.toSorted((a, b) => a[3] - b[3])) {
			sum += Math.max(0, to - Math.max(from, until));
			until = Math.max(until, to);
		}
		return sum;
	};
	const sums = Object.entries(Object.groupBy(own, (row) => row[1])).map(([kind, rows]) => [kind, busy(rows)]);
	const top = Object.entries(labels).toSorted((a, b) => b[1] - a[1]).slice(0, 12);
	const round = (rows) => Object.fromEntries(rows.map(([k, v]) => [k, +v.toFixed(1)]));
	const longest = (kind) => +Math.max(0, ...own.filter((row) => row[1] === kind).map((row) => row[4] - row[3])).toFixed(1);
	return { passes: own.length, busyMs: Math.round(busy(own)), ms: round(sums), longestPass: { optical: longest('optical'), live: longest('live'), frame: longest('frame') }, top: round(top) };
}

function told({ frames, work, gaps, inputs, edits, passes, probeMs }, spans, which, from, to) {
	const moving = among(spans);
	const own = frames.filter((f) => f.which === which && Number.isFinite(f.done));
	const { shown, unmatched, unseen } = shownInputs(inputs, own);
	const held = shown.filter(({ input }) => moving(input));
	const between = [];
	for (const [a, b] of spans) {
		const within = own.filter((f) => f.done >= a && f.done <= b);
		for (let i = 1; i < within.length; i++) between.push([within[i - 1].done, within[i].done]);
	}
	const made = edits.map((edit) => ({ ...edit, frame: own.find((f) => f.epoch === edit.epoch && f.at >= edit.from) })).filter(({ frame }) => frame);
	const sent = (kind, a, b) => work.filter((w) => w.kind === kind && w.at >= a && w.at <= b).length;
	return {
		seconds: +((to - from) / 1000).toFixed(1),
		moved: +(spans.reduce((sum, [a, b]) => sum + b - a, 0) / 1000).toFixed(1),
		inputs: inputs.filter(({ at }) => moving(at)).length,
		frames: own.filter((f) => moving(f.at)).length,
		/** Frames from a place that nobody asked for, and places that were never drawn. */
		unmatched, unseen,
		inputToDone: spread(held.map((f) => f.done - f.input)),
		inputToSubmit: spread(held.map((f) => f.at - f.input)),
		/** Only of the inputs that a frame was drawn for, not of those that were passed over. */
		shownToDone: spread(held.filter((f) => f.own).map((f) => f.done - f.input)),
		...(edits.length ? { edits: { made: edits.length, drawn: made.length, taking: spread(edits.map((e) => e.taken - e.from)), inputToDone: spread(made.map((e) => e.frame.done - e.input)) } } : {}),
		presentGap: spread(between.map(([a, b]) => b - a)),
		worstGaps: between.toSorted((a, b) => b[1] - b[0] - a[1] + a[0]).slice(0, 4).map(([a, b]) => ({
			at: Math.round(a - from), ms: Math.round(b - a),
			pageGap: Math.round(Math.max(0, ...gaps.filter(([at]) => at >= a && at <= b + 20).map(([, ms]) => ms))),
			sent: Object.fromEntries(['frame', 'live', 'page', 'optical'].map((kind) => [kind, sent(kind, a, b)])),
		})),
		pageGap: spread(gaps.filter(([at]) => moving(at)).map(([, ms]) => ms)),
		sent: Object.fromEntries(['frame', 'live', 'page', 'optical'].map((kind) => [kind, work.filter((w) => w.kind === kind && moving(w.at)).length])),
		...(GPU ? { gpu: onGpu(passes, moving) } : {}),
		probeMs: Math.round(probeMs),
	};
}

/** Time of the page's thread by what it was for: the nearest of these that is on the stack. */
const PARTS = [[/\/live-light\//, 'live-light'], [/\/optics\//, 'optics'], [/\/transport\//, 'transport'], [/\/skylight\//, 'skylight'], [/\/g4\/|\/gpu-photons\//, 'g4'], [/\/render\//, 'render'], [/three/, 'three'], [/svelte/, 'svelte'], [/\/src\/|packages\//, 'editor']];
function byPart({ nodes, samples, timeDeltas }) {
	const own = new Map(nodes.map((node) => [node.id, node]));
	for (const node of nodes) for (const child of node.children ?? []) own.get(child).above = node;
	const [sums, whole, names] = [{}, {}, {}];
	samples.forEach((id, i) => {
		const ms = timeDeltas[i] / 1000;
		const leaf = own.get(id);
		if (leaf.callFrame.functionName === '(idle)') return;
		let part = null;
		const [within, seenHere] = [new Set(), new Set()];
		for (let node = leaf; node; node = node.above) {
			const { url, functionName, lineNumber } = node.callFrame;
			const found = PARTS.find(([way]) => way.test(url))?.[1];
			if (found) part ??= found, within.add(found);
			if (found && found !== 'three' && found !== 'svelte') seenHere.add(`${functionName || '·'}@${url.split('?')[0].split('/').at(-1)}:${lineNumber + 1}`);
		}
		part ??= leaf.callFrame.functionName.startsWith('(') ? leaf.callFrame.functionName : 'other';
		sums[part] = (sums[part] ?? 0) + ms;
		for (const name of within) whole[name] = (whole[name] ?? 0) + ms;
		for (const name of seenHere) names[name] = (names[name] ?? 0) + ms;
	});
	const top = (rows, n) => Object.fromEntries(Object.entries(rows).toSorted((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, Math.round(v)]));
	return { nearest: top(sums, 12), within: top(whole, 9), functions: top(names, 40) };
}

const heaps = HEAPS ? await watchHeaps(PORT) : null;
try {
	const page = await browser.newPage({ viewport: { width: 1920, height: 600 } });
	page.on('console', (m) => (m.type() === 'error' || /destroy|validation|invalid/i.test(m.text())) && out.errors.push(m.text().slice(0, 500)));
	page.on('pageerror', (error) => out.errors.push(String(error).slice(0, 500)));
	const told9 = [];
	page.on('console', (m) => m.text().startsWith('cp09c-') && told9.push(m.text()));
	await page.addInitScript(watch, { timed: !!GPU, off: G4 === 'off' });
	const profiler = PROFILE ? await page.context().newCDPSession(page) : null;
	if (profiler) {
		await profiler.send('Profiler.enable');
		await profiler.send('Profiler.setSamplingInterval', { interval: 1000 });
	}
	await page.goto(server.resolvedUrls.local[0] + 'tests/e2e/g4-stage-6b/mounted.html?backend=webgpu');
	await page.waitForFunction(() => window.g4Exhibition?.load, null, { timeout: 60000 });
	await page.evaluate(handOnView);

	const world = WORLD === 'hall' ? { variant: 'hall' } : {};
	const thing = WORLD === 'hall' ? 'hall-column-0' : 'gallery-bench-centre';
	let serial = 1;
	const load = (options) =>
		page.evaluate(([options]) => window.g4Exhibition.load(options), [{ ...world, revisionId: `g4-stage-6b-${serial++}`, preview: false, ...options }]);
	const pose = await page.evaluate((name) => (window.g4Exhibition.setNamedPose(name), window.g4Exhibition.info().pose), WORLD);
	const look = (which) => page.evaluate(([which, pose]) => window.lookFrom(which, pose), [which, pose]);
	const now = () => page.evaluate(() => performance.now());
	const state = (which) =>
		page.evaluate((which) => {
			const v = window.__biskiqWorldQualification?.[which]?.snapshot();
			if (!v) return null;
			return {
				epoch: v.epochKey,
				generation: v.caustic?.generationId ?? null,
				wrong: v.g3?.wrongEpochPresentations ?? 0,
				reason: v.caustic?.lastReason ?? null,
				live: v.skylight?.live ?? null,
				slices: v.caustic?.lastReport?.sliceTelemetry ?? null,
				device: v.device ?? null,
				coordinator: v.coordinator ?? null,
				capacity: v.capacity ? { ...v.capacity } : null,
			};
		}, which);

	/** A hand that moves for `seconds` at the rate of a mouse, `MOVE` ms at a time with `REST` ms between. */
	async function hand(left, seconds) {
		const [spans, sent] = [[], []];
		const [cx, cy] = [left + 480, 300];
		const began = performance.now();
		for (let turn = 0; performance.now() - began < 1000 * seconds; turn++) {
			await page.mouse.move(cx, cy);
			await page.mouse.down();
			const from = await now();
			const start = performance.now();
			while (performance.now() - start < MOVE && performance.now() - began < 1000 * seconds) {
				const t = (performance.now() - start) / 1000;
				// Not awaited: a hand does not wait for a page that is slow to answer.
				sent.push(page.mouse.move(cx + 120 * Math.sin(1.8 * t), cy + 40 * Math.sin(1.1 * t)));
				await new Promise((done) => setTimeout(done, 8));
			}
			await Promise.all(sent.splice(0));
			spans.push([from, await now()]);
			await page.mouse.up();
			await new Promise((done) => setTimeout(done, REST));
		}
		return spans;
	}
	/** When light was first drawn for the World as it is now, and when its final pass was. */
	async function settle(which, from) {
		for (;;) {
			const [light, frames, at] = await page.evaluate((which) => [window.seen.light.filter((row) => row.which === which), window.seen.frames.filter((f) => f.which === which).map((f) => [f.at, f.done]), performance.now()], which);
			const epoch = light.at(-1)?.epoch;
			const own = light.filter((row) => row.epoch === epoch && row.at >= from);
			const shown = (row) => {
				if (!row) return undefined;
				// The frame that was being written down when the stage said that it draws this.
				const frame = frames.find(([sent, done]) => sent >= (row.drawnAt ?? row.at) - 1 && Number.isFinite(done) && done);
				return frame && +((frame[1] - from) / 1000).toFixed(2);
			};
			const clocks = { lit: shown(own.find((row) => row.lit)) ?? null, settled: shown(own.find((row) => row.final && row.terminal)) ?? null, spp: own.at(-1)?.spp ?? null };
			if (clocks.settled !== null) return clocks;
			if (at - from > 1000 * LIMIT) return { ...clocks, reason: own.at(-1)?.reason ?? 'no light was drawn' };
			await page.waitForTimeout(250);
		}
	}

	for (const name of STEPS.split(',')) {
		const which = name === 'preview' ? 'preview' : 'stage';
		const left = which === 'preview' ? 960 : 0;
		await page.evaluate(() => Object.values(window.seen).forEach((list) => Array.isArray(list) && (list.length = 0)));
		await page.evaluate(() => (window.seen.probeMs = 0));
		await profiler?.send('Profiler.start');
		const from = await now();
		let spans = [];
		let cancelled = null;
		if (name === 'cold') {
			await page.evaluate(() => window.g4Exhibition.setTurn('stage'));
			await load({});
			await look('stage');
			spans = await hand(left, +SECONDS);
		} else if (name === 'publish') {
			await load({ edit: true, moved: { id: thing, by: [0.5, 0, 0] } });
			const deadline = Date.now() + 1000 * LIMIT;
			const done = () =>
				page.evaluate(([which, from]) => {
					const own = window.seen.light.filter((row) => row.which === which && row.at >= from);
					const epoch = own.at(-1)?.epoch;
					return own.some((row) => row.epoch === epoch && row.final && row.terminal);
				}, [which, from]);
			do spans.push(...(await hand(left, 4)));
			while (!(await done()) && Date.now() < deadline);
		} else if (name === 'edit') {
			await page.evaluate(([world, thing]) => {
				let serial = 0;
				window.editWith((by) => ({ ...world, preview: false, edit: true, revisionId: `g4-stage-6b-edit-${serial++}`, moved: { id: thing, by: [by, 0, 0] } }));
			}, [world, thing]);
			spans = await hand(left, +SECONDS);
			await page.evaluate(async () => {
				await window.edits.busy;
				window.editWith(null);
			});
		} else if (name === 'orbit') {
			await load({ edit: true, moved: { id: thing, by: [0.5, 0, 0] } });
			spans = await hand(left, +SECONDS);
		} else if (name === 'reverse') {
			await load({ edit: true, moved: { id: thing, by: [0.3, 0, 0] } });
			await page.waitForTimeout(3000);
			await load({ edit: true });
			spans = await hand(left, +SECONDS);
		} else if (name === 'preview' || name === 'stage') {
			if (name === 'preview') await load({ edit: true, preview: true });
			await page.evaluate((turn) => window.g4Exhibition.setTurn(turn), name);
			await page.waitForFunction((which) => window.__biskiqCanvasView?.(which), name, { timeout: 60000 });
			await look(name);
			spans = await hand(left, +SECONDS);
		} else if (name === 'cancel') {
			cancelled = [];
			for (let trial = 0; trial < +TRIALS; trial++) {
				if (CANCEL) {
					await page.waitForFunction(() => !window.__biskiqWorldQualification.stage.snapshot().caustic?.running, null, { timeout: 1000 * LIMIT });
					await page.waitForTimeout(1500);
					told9.length = 0;
				}
				const held = await page.evaluate(() => window.__biskiqWorldQualification.stage.snapshot().caustic?.generationId ?? null);
				await load({ edit: true, moved: { id: thing, by: [0.1 * (trial + 1), 0, 0] } });
				if (CANCEL) {
					const until = Date.now() + 1000 * LIMIT;
					while (!told9.includes(`cp09c-state:${CANCEL}`)) {
						if (Date.now() > until) throw new Error(`the solve never entered ${CANCEL}`);
						await new Promise((done) => setTimeout(done, 5));
					}
					// Of the plan's wait, the base is on screen by then.
					if (CANCEL === 'plan')
						await page.waitForFunction((held) => {
							const id = window.__biskiqWorldQualification.stage.snapshot().caustic?.generationId;
							return id && id !== held && window.seen.light.some((row) => row.generation === id && row.lit && row.drawnAt !== undefined);
						}, held, { timeout: 1000 * LIMIT, polling: 20 }).catch(async (error) => {
							const seen = await page.evaluate(() => { const own = window.__biskiqWorldQualification.stage.snapshot(); return { caustic: { ...own.caustic, lastReport: own.caustic?.lastReport?.labels }, presented: own.g3?.presented ?? null, shown: own.g3?.shown }; });
							throw new Error(`no base on screen while its plan was held: ${JSON.stringify({ held, seen, told: told9 })}; ${error.message}`);
						});
				} else await page.waitForTimeout(300 + (trial * 9000) / +TRIALS);
				const leftBefore = CANCEL ? told9.some((text) => text.startsWith(`cp09c-left:${CANCEL}`)) : null;
				const cut = CANCEL ? await page.evaluate(() => ({ at: performance.now(), epoch: window.seen.light.at(-1)?.epoch ?? null })) : null;
				const next = { ...world, revisionId: `g4-stage-6b-${serial++}`, preview: false, edit: true, moved: { id: thing, by: [0.1 * (trial + 1), 0, 0.2] } };
				cancelled.push(await page.evaluate(async (next) => {
					const { measureWorkerCancellation } = await import('/tests/e2e/g4-stage-6b-ws5/cancellation-latency.ts');
					const { stage } = window.__biskiqWorldQualification;
					const during = stage.snapshot().caustic?.ws6Progress ?? null;
					// What the page tells its workers from here on: an edit is prepared first, and only then is the solve told to stop.
					const told = [];
					const post = Worker.prototype.postMessage;
					Worker.prototype.postMessage = function (message, ...rest) {
						// Each question of this probe is a product that it asks for and releases.
						if (message?.family && !/request-product|^release$/.test(message.family)) told.push([performance.timeOrigin + performance.now(), message.family, message.tokenId]);
						return post.call(this, message, ...rest);
					};
					// What is on screen as the edit is made, and what is installed once the page has left that World.
					const epochOf = (id) => id?.split('/').slice(1, 3).join('/') ?? null;
					const now = () => stage.snapshot();
					const atCut = (() => {
						const v = now();
						const c = v.caustic ?? {};
						const drawn = window.seen.light.findLast((row) => row.which === 'stage');
						return { generation: c.generationId ?? null, provisional: c.provisional ?? null, base: c.lastReport?.labels?.filter((label) => label.startsWith('ws6-base')) ?? null, litDrawn: Boolean(drawn?.lit && drawn.drawnAt !== undefined && drawn.generation === c.generationId) };
					})();
					const before = now().epochKey;
					const left = { at: null, stale: [] };
					const seen = new Set([atCut.generation]);
					const watch = setInterval(() => {
						const v = now();
						if (v.epochKey === before) return seen.add(v.caustic?.generationId ?? null);
						left.at ??= performance.timeOrigin + performance.now();
						const id = v.caustic?.generationId ?? null;
						if (id && !seen.has(id) && epochOf(id) === epochOf(atCut.generation)) left.stale.push(id), seen.add(id);
					}, 1);
					const result = await measureWorkerCancellation({
						now: () => performance.now(),
						epochNow: () => performance.timeOrigin + performance.now(),
						sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
						queryStatus: () => stage.causticWorkerStatus(),
						// Another World, as an edit brings it. What holds no scratch ends with it.
						trigger: () => void window.g4Exhibition.load(next),
					}, { armTimeoutMs: 30000 });
					Worker.prototype.postMessage = post;
					const edited = performance.timeOrigin + performance.now() - (result.latencyMs ?? result.waitedMs ?? 0);
					const exit = (await stage.causticWorkerStatus())?.recentExits.find((own) => own.tokenId === result.tokenId);
					const asked = told.find(([, family, token]) => family === 'cancel' && token === result.tokenId) ?? told.find(([, family]) => /snapshot|activate|realm/.test(family));
					// The GPU is done with what the solve left once none is charged, unless the next one is at it by then.
					let retired = exit?.jobScratchAtExit.gpu === 0 ? 0 : null;
					while (exit && retired === null && performance.timeOrigin + performance.now() - exit.producerExitedAtMs < 1000) {
						if ((await stage.causticWorkerStatus())?.jobScratch.gpu === 0) retired = performance.timeOrigin + performance.now() - exit.producerExitedAtMs;
						else await new Promise((done) => setTimeout(done, 1));
					}
					// What the stopped solve still holds, until none is charged to it: by its own token, not the worker.
					const held = { cpuMs: exit?.tokenScratchAtExit?.cpu === 0 ? 0 : null, gpuMs: exit?.tokenScratchAtExit?.gpu === 0 ? 0 : null, atExit: exit?.tokenScratchAtExit ?? null, last: null };
					while (exit && (held.cpuMs === null || held.gpuMs === null) && performance.timeOrigin + performance.now() - exit.producerExitedAtMs < 10000) {
						const status = await stage.causticWorkerStatus();
						if (status) {
							const own = status.pendingRetirement[result.tokenId] ?? { gpu: 0, cpu: 0 };
							const after = Math.max(0, status.sampledAtMs - exit.producerExitedAtMs);
							if (own.cpu === 0) held.cpuMs ??= after;
							if (own.gpu === 0) held.gpuMs ??= after;
							held.last = own;
						}
						await new Promise((done) => setTimeout(done, 2));
					}
					await new Promise((done) => setTimeout(done, 500));
					clearInterval(watch);
					const boundary = { leftAfterEditMs: left.at === null ? null : left.at - edited, stale: left.stale };
					const stages = exit && asked ? { prepared: asked[0] - edited, dispatched: exit.stopObservedAtMs - asked[0], left: exit.producerExitedAtMs - exit.stopObservedAtMs, hostFree: exit.jobScratchAtExit.cpu === 0, gpuRetired: retired } : null;
					return { ...result, atCut, held, boundary, stages, asked: asked && asked[1], fromRequest: exit && asked ? exit.producerExitedAtMs - asked[0] : null, families: asked ? undefined : [...new Set(told.map((own) => own[1]))], during: during && { step: during.step, state: during.state }, sinceStop: exit ? exit.producerExitedAtMs - exit.stopObservedAtMs : null, left: exit?.jobScratchAtExit ?? null, holders: exit?.scratchOwnersAtExit ?? null };
				}, next));
				if (CANCEL) {
					await page.waitForTimeout(1000);
					// Light of the World that was left, shown after it was left, would be a late completion.
					const late = await page.evaluate(([cut, held]) => window.seen.light.filter((row) => row.at > cut.at + 100 && row.epoch === cut.epoch && row.generation && row.generation !== held).length, [cut, held]);
					Object.assign(cancelled.at(-1), { state: CANCEL, leftBefore, leftEver: told9.filter((text) => text.startsWith(`cp09c-left:${CANCEL}`)), late });
				}
			}
		} else throw new Error(`Unknown step ${name}.`);
		const taken = profiler && (await profiler.send('Profiler.stop')).profile;
		if (taken && RAW) writeFileSync(`${OUT}/${tag}-${name}.cpuprofile`, JSON.stringify(taken));
		const profile = taken && byPart(taken);
		const wanted = name !== 'cancel' && SETTLE.split(',').includes(name);
		const clocks = wanted ? await settle(which, from) : {};
		// Light that follows edits is made ready once the settled light is on screen.
		if (wanted && name === 'cold') await page.waitForFunction(() => { const live = window.__biskiqWorldQualification?.stage?.snapshot()?.skylight?.live; return !live || live.ready || live.refused; }, null, { timeout: 30000 }).catch(() => out.errors.push('no live light within 30 s'));
		await page.waitForTimeout(400);
		if (GPU) await page.evaluate(async () => (await window.readClocks(), await new Promise((done) => setTimeout(done, 200))));
		const to = await now();
		const seen = await page.evaluate(() => structuredClone(window.seen));
		const published = name !== 'publish' ? null : seen.light.filter((row, i, all) => row.which === which && row.at >= from && row.generation && row.generation !== all[i - 1]?.generation).map((row) => ({ at: Math.round(row.at - from), drawnAt: row.drawnAt === undefined ? null : Math.round(row.drawnAt - from), final: row.final, moving: among(spans)(row.drawnAt ?? row.at) }));
		const row = { name, ...(published ? { published } : {}), ...clocks, ...told(seen, spans, which, from, to), ...(profile ? { profile } : {}), ...(cancelled ? { cancelled: { released: spread(cancelled.filter((c) => c.confirmed).map((c) => c.workerReportedMs)), observed: spread(cancelled.filter((c) => c.confirmed && c.stopObservedMs !== null).map((c) => c.stopObservedMs)), trials: cancelled } } : {}), light: seen.light, state: await state(which) };
		if (heaps) row.heaps = await heaps.kept();
		if (RAW) writeFileSync(`${OUT}/${tag}-${name}.raw.json`, JSON.stringify({ spans, ...seen }));
		out.steps.push(row);
		out.load.push(loadavg());
		save();
		const { state: last, heaps: _, light: __, profile: ___, ...brief } = row;
		console.log(tag, JSON.stringify({ ...brief, wrong: last?.wrong, slices: last?.slices && { count: last.slices.sliceCount, longestMs: +last.slices.longestUnitMs.toFixed(1), over16: last.slices.watchdogBreaches, over32: last.slices.breaches.filter((own) => own.elapsedMs > 32).map((own) => [own.phase, +own.elapsedMs.toFixed(1)]) }, live: last?.live, slotWaitMs: Math.round(last?.device?.slotWaitMs ?? 0), groups: last?.device?.groups }));
		if (wanted && clocks.settled === null) process.exitCode = 1;
	}
} finally {
	if (heaps) out.heapLog = heaps.log;
	heaps?.close();
	out.load.push(loadavg());
	save();
	if (out.errors.length) console.log('errors', out.errors.length, JSON.stringify([...new Set(out.errors)].slice(0, 6)));
	await browser.close();
	await server.close();
}
