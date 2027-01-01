// How the mounted editor answers a hand while its light is solved: real pointer input on the Stage and
// on the detached Preview, during a cold solve, an object drag, its reversal and the change of view.
//
//   OUT=<folder> [ED=<editor of another checkout>] [G4=off] [WORLD=gallery|hall] [STEPS=cold,drag,reverse,preview,stage]
//   [SECONDS=8] [BURST=<ms moving>,<ms resting>] [LIMIT=150] [RAW=1] [HEAPS=1] node responsive.mjs <tag>
//
// Every pointer event is followed to the frame that shows it, and that frame until the GPU says it is done:
// what is told is `input → done`, not the time on the page's thread. `G4=off` is the same editor without
// focused light, for the 10% rule. `HEAPS=1` adds what each thread holds and where it comes from, and
// slows them all: its times are not to be told. Runs on a busy machine say so in `load`, and prove nothing.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';
import { watchHeaps } from './heaps.mjs';

const own = fileURLToPath(new URL('../../../..', import.meta.url)).replace(/\/$/, '');
const { OUT, ED = own, G4 = 'on', WORLD = 'gallery', STEPS = 'cold,drag,reverse,preview,stage', SECONDS = '8', LIMIT = '150', BURST = '3500,500', RAW, HEAPS } = process.env;
const [tag] = process.argv.slice(2);
const [MOVE, REST] = BURST.split(',').map(Number);
if (!OUT || !tag) throw new Error('OUT and a tag are needed.');
mkdirSync(OUT, { recursive: true });
const git = (...args) => execFileSync('git', ['-C', ED, ...args]).toString().trim();
const req = createRequire(ED + '/package.json');
const { createServer } = await import(req.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));
const { chromium } = req('playwright');

const off = {
	name: 'without-focused-light',
	enforce: 'pre',
	transform(code, id) {
		if (G4 !== 'off' || !id.split('?')[0].endsWith('/skylight/world-skylight.svelte.ts')) return;
		const at = 'optical && !caustic && optical.caustic && optical.dependencyKey';
		if (!code.includes(at)) throw new Error('world-skylight no longer makes its controller the same way.');
		return code.replace(at, () => `false && ${at}`);
	},
};
const server = await createServer({
	root: ED,
	plugins: [off],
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
	tag, G4, WORLD, sha: git('rev-parse', 'HEAD'), dirty: git('status', '--short', '--', 'src') !== '',
	browser: browser.version(), load: [loadavg()], steps: [], errors: [],
};
const save = () => writeFileSync(`${OUT}/${tag}.json`, JSON.stringify(out, null, '\t'));

/** Runs in the page before anything else: what is asked of the GPU, and when it is done. */
function watch() {
	const seen = (window.seen = { inputs: [], frames: [], work: [], gaps: [] });
	let [waiting, inFrame, draws, last] = [null, false, false, 0];
	const raf = window.requestAnimationFrame.bind(window);
	window.requestAnimationFrame = (callback) =>
		raf((now) => {
			inFrame = true;
			try {
				callback(now);
			} finally {
				inFrame = false;
			}
		});
	const beat = (now) => {
		if (last) seen.gaps.push([now, now - last]);
		last = now;
		raf(beat);
	};
	raf(beat);
	const { getCurrentTexture } = GPUCanvasContext.prototype;
	GPUCanvasContext.prototype.getCurrentTexture = function () {
		draws = true;
		return getCurrentTexture.call(this);
	};
	const { submit } = GPUQueue.prototype;
	GPUQueue.prototype.submit = function (commands) {
		submit.call(this, commands);
		const at = performance.now();
		const kind = draws ? 'frame' : inFrame ? 'page' : 'optical';
		const row = { kind, at, input: null, done: null };
		if (draws) {
			row.input = waiting;
			waiting = null;
			seen.frames.push(row);
		}
		draws = false;
		seen.work.push(row);
		this.onSubmittedWorkDone().then(
			() => (row.done = performance.now()),
			() => (row.done = NaN),
		);
	};
	window.addEventListener(
		'pointermove',
		(event) => {
			seen.inputs.push(event.timeStamp);
			waiting ??= event.timeStamp;
		},
		true,
	);
}

/** Neither view of this harness has a camera of its own to drag, so a hand on one turns its eye here. */
function handOnView() {
	const home = {};
	let held = null;
	window.lookFrom = (which, pose) => {
		home[which] = pose;
		if (which === 'stage') window.g4Exhibition.setPose(pose);
		else window.__biskiqCanvasView('preview', { position: pose.eye, target: pose.target, fov: pose.fov });
	};
	window.addEventListener('pointerdown', (event) => {
		const which = event.clientX < 960 ? 'stage' : 'preview';
		if (home[which]) held = { which, x: event.clientX, y: event.clientY, home: home[which] };
	}, true);
	window.addEventListener('pointerup', () => (held = null), true);
	window.addEventListener('pointermove', (event) => {
		if (!held) return;
		const { eye, target, fov } = held.home;
		const [turn, lift] = [(event.clientX - held.x) * 0.002, (event.clientY - held.y) * 0.002];
		const [dx, dz] = [eye[0] - target[0], eye[2] - target[2]];
		const [c, s] = [Math.cos(turn), Math.sin(turn)];
		const pose = { target, fov, eye: [target[0] + c * dx - s * dz, eye[1] + lift, target[2] + s * dx + c * dz] };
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

/** What the GPU did between two times; one piece begins when the one before it is done. */
function service(work, from, to) {
	const sums = { frame: 0, page: 0, optical: 0 };
	const pieces = [];
	let free = 0;
	for (const { kind, at, done } of work) {
		if (!Number.isFinite(done)) continue;
		const took = Math.max(0, done - Math.max(free, at));
		free = Math.max(free, done);
		if (at < from || at > to) continue;
		sums[kind] += took;
		if (kind === 'optical') pieces.push(took);
	}
	return { ms: Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, Math.round(v)])), piece: spread(pieces) };
}

function told({ frames, work, gaps, inputs }, spans, from, to) {
	const moving = (at) => spans.some(([a, b]) => at >= a && at <= b);
	const shown = frames.filter((f) => Number.isFinite(f.done) && f.input !== null && moving(f.input));
	const between = [];
	for (const [a, b] of spans) {
		const within = frames.filter((f) => f.done >= a && f.done <= b);
		for (let i = 1; i < within.length; i++) between.push(within[i].done - within[i - 1].done);
	}
	return {
		seconds: +((to - from) / 1000).toFixed(1),
		inputs: inputs.filter(moving).length,
		inputToDone: spread(shown.map((f) => f.done - f.input)),
		inputToSubmit: spread(shown.map((f) => f.at - f.input)),
		presentGap: spread(between),
		pageGap: spread(gaps.filter(([at]) => moving(at)).map(([, ms]) => ms)),
		moving: spans.map(([a, b]) => service(work, a, b)).reduce((sum, { ms }) => ({ frame: sum.frame + ms.frame, page: sum.page + ms.page, optical: sum.optical + ms.optical }), { frame: 0, page: 0, optical: 0 }),
		all: service(work, from, to),
	};
}

const heaps = HEAPS ? await watchHeaps(PORT) : null;
try {
	const page = await browser.newPage({ viewport: { width: 1920, height: 600 } });
	page.on('console', (m) => (m.type() === 'error' || /destroy|validation|invalid/i.test(m.text())) && out.errors.push(m.text().slice(0, 500)));
	page.on('pageerror', (error) => out.errors.push(String(error).slice(0, 500)));
	await page.addInitScript(watch);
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
		page.evaluate(([which, off]) => {
			const v = window.__biskiqWorldQualification?.[which]?.snapshot();
			if (!v) return null;
			const [c, g] = [v.caustic, v.g3 ?? {}];
			return {
				epoch: v.epochKey,
				generation: c?.generationId ?? null,
				lit: off ? !!v.skylight?.bounce?.fine : !!c?.generationId,
				settled: off ? !!v.skylight?.bounce?.fine && !!g.shown && !g.running : c?.lastStatus === 'published' && !c.running && !!g.shown,
				wrong: g.wrongEpochPresentations ?? 0,
				reason: c?.lastReason ?? null,
				device: v.device ?? null,
				coordinator: v.coordinator ?? null,
				capacity: v.capacity ? { ...v.capacity } : null,
			};
		}, [which, G4 === 'off']);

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
	async function settle(which, from) {
		const clocks = {};
		for (;;) {
			const s = await state(which);
			const at = +(((await now()) - from) / 1000).toFixed(2);
			if (s?.lit) clocks.lit ??= at;
			if (s?.settled) return { ...clocks, settled: at };
			if (at > +LIMIT) return { ...clocks, settled: null, reason: s?.reason ?? null };
			await page.waitForTimeout(100);
		}
	}

	for (const name of STEPS.split(',')) {
		const which = name === 'preview' ? 'preview' : 'stage';
		const left = which === 'preview' ? 960 : 0;
		await page.evaluate(() => Object.values(window.seen).forEach((list) => (list.length = 0)));
		const from = await now();
		let spans = [];
		if (name === 'cold') {
			await page.evaluate(() => window.g4Exhibition.setTurn('stage'));
			await load({});
			await look('stage');
			spans = await hand(left, +SECONDS);
		} else if (name === 'drag') {
			// The thing follows the hand by accepted edits, as fast as they are taken.
			let dragging = true;
			const edits = (async () => {
				for (let i = 0; dragging; i++) await load({ edit: true, moved: { id: thing, by: [0.5 * Math.sin(i / 6), 0, 0] } });
			})();
			spans = await hand(left, Math.min(4, +SECONDS));
			dragging = false;
			await edits;
			await load({ edit: true, moved: { id: thing, by: [0.5, 0, 0] } });
			spans.push(...(await hand(left, +SECONDS)));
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
		} else throw new Error(`Unknown step ${name}.`);
		const clocks = await settle(which, from);
		await page.waitForTimeout(300);
		const to = await now();
		const seen = await page.evaluate(() => structuredClone(window.seen));
		const row = { name, ...clocks, ...told(seen, spans, from, to), state: await state(which) };
		if (heaps) row.heaps = await heaps.kept();
		if (RAW) writeFileSync(`${OUT}/${tag}-${name}.raw.json`, JSON.stringify({ spans, ...seen }));
		out.steps.push(row);
		out.load.push(loadavg());
		save();
		const { state: last, heaps: _, ...brief } = row;
		console.log(tag, JSON.stringify({ ...brief, wrong: last?.wrong, slotWaitMs: Math.round(last?.device?.slotWaitMs ?? 0), groups: last?.device?.groups }));
		if (clocks.settled === null) process.exitCode = 1;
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
