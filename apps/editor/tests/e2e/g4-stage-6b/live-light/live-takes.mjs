// Scripted takes of the `dynamic` exhibition: films, picture times, and frozen pictures against
// references that a fresh page settles. What each take is and what it must meet:
// docs/qa/g4-stage-6b/ws7-evidence.md.
//
//   OUT=<folder> [SURFACE=stage|preview] [TAKES=lamp,opaque,metal,glass,sun,camera]
//   [PART=film,frozen,gesture] [FILM=0] node live-takes.mjs
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ed = fileURLToPath(new URL('../../../..', import.meta.url)).replace(/\/$/, '');
const {
	OUT,
	SURFACE = 'stage',
	TAKES = 'lamp,opaque,metal,glass,sun,camera',
	PART = SURFACE === 'stage' ? 'film,frozen,gesture' : 'film,frozen',
	FILM = '1',
	LIMIT = '180',
} = process.env;
if (!OUT) throw new Error('OUT is needed.');
mkdirSync(OUT, { recursive: true });
const req = createRequire(ed + '/package.json');
const { createServer } = await import(req.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));
const { chromium } = req('playwright');

/** As `EXHIBITION_POSES.dynamic`. */
const POSE = { eye: [9, 1.7, 3.7], target: [5.2, 0.95, 2.7], fov: 58 };
const swing = (t, from, to, turns = 1) =>
	t < from || t > to ? 0 : Math.sin((2 * Math.PI * turns * (t - from)) / (to - from));
/** Out over a second, there until `back`, and home over another. */
const outAndBack = (t, back) => Math.max(0, Math.min(1, t, back + 1 - t));
const move = (id, by) => ({ moved: { id, by } });
/** State of the World and the eye at each time, and the times whose pictures are frozen. */
const TAKE = {
	lamp: {
		seconds: 8,
		at: (t) => {
			const s = swing(t, 0, 3) + swing(t, 3, 4.5);
			const jumped = t >= 5 && t < 7;
			return move('gallery-light-centre', jumped ? [-1.2, -0.6, -2] : [1.2 * s, 0, -1.2 * s]);
		},
		frozen: [0.75, 2.25, 6],
	},
	opaque: { seconds: 5, at: (t) => move('dynamic-baffle', [0, 0, 1.6 * outAndBack(t, 3)]), frozen: [0.5, 2] },
	metal: { seconds: 5, at: (t) => move('exhibit-brass-form', [-0.12 * swing(t, 0, 4), 0, 0.12 * swing(t, 0, 4)]), frozen: [1, 3] },
	glass: { seconds: 5, at: (t) => move('exhibit-glass-orb', [0, 0, -0.15 * swing(t, 0, 4)]), frozen: [1, 3] },
	sun: { seconds: 6, at: (t) => ({ localHour: 8.2 + 1.4 * Math.min(1, t / 4) * (t < 5 ? 1 : 0) }), frozen: [2, 4.5] },
	camera: {
		seconds: 5,
		at: () => ({}),
		eye: (t) => [POSE.eye[0] - 0.5 * swing(t, 0, 4), POSE.eye[1], POSE.eye[2] + 0.5 * swing(t, 0, 4)],
		frozen: [1],
	},
};
const names = TAKES.split(',');
for (const name of names) if (!TAKE[name]) throw new Error(`No take ${name}; there are ${Object.keys(TAKE).join(', ')}.`);

const server = await createServer({
	root: ed,
	configFile: ed + '/tests/e2e/g4-stage-6b/vite.config.ts',
	server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
	logLevel: 'error',
});
await server.listen();
const browser = await chromium.launch({
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
const BASE = { variant: 'dynamic', lampShadows: true, preview: SURFACE === 'preview' };
const out = { surface: SURFACE, takes: {}, errors: [] };

/** A page of its own that shows one state, and rests until its light has settled. */
async function open(state, pose) {
	const page = await browser.newPage({ viewport: { width: 1920, height: 600 } });
	page.on('console', (m) => m.type() === 'error' && out.errors.push(m.text().slice(0, 500)));
	page.on('pageerror', (e) => out.errors.push(String(e).slice(0, 500)));
	await page.goto(server.resolvedUrls.local[0] + 'tests/e2e/g4-stage-6b/mounted.html?backend=webgpu');
	await page.waitForFunction(() => window.g4Exhibition?.load, null, { timeout: 60000 });
	await page.evaluate(
		async ([surface, base, state, pose]) => {
			window.look = (at) =>
				surface === 'stage'
					? window.g4Exhibition.setPose(at)
					: window.__biskiqCanvasView?.('preview', { position: at.eye, target: at.target, fov: at.fov });
			window.state = () => {
				const s = window.__biskiqWorldQualification?.[surface]?.snapshot?.();
				return {
					settled: s?.causticNavigation?.state === 'installed',
					traced: s?.g3?.shown ?? false,
					solves: s?.skylight?.jobQueue?.starts ?? 0,
					live: s?.skylight?.live ?? null,
					sky: s?.skylight?.sky ?? null,
					/** Told when it never settles. */
					why: () => ({ navigation: s?.causticNavigation, caustic: s?.caustic, optical: s?.optical, capacity: s?.capacity }),
				};
			};
			window.passes = () => {
				const { requested, published, finals } = window.__biskiqWorldQualification[surface].snapshot().g3 ?? {};
				return JSON.stringify([requested, published, finals]);
			};
			window.canvasOf = () => document.querySelector(`[data-pane="${surface}"] canvas`);
			window.show = (state, revisionId) => window.g4Exhibition.load({ ...base, ...state, revisionId, edit: true });
			/** A small copy of the picture on screen, to tell pictures apart. */
			window.glance = () => {
				const canvas = window.canvasOf();
				const small = (window.small ??= new OffscreenCanvas(canvas.width >> 4, canvas.height >> 4).getContext('2d', { willReadFrequently: true }));
				small.imageSmoothingQuality = 'high';
				small.clearRect(0, 0, small.canvas.width, small.canvas.height);
				small.drawImage(canvas, 0, 0, small.canvas.width, small.canvas.height);
				const { data } = small.getImageData(0, 0, small.canvas.width, small.canvas.height);
				// A canvas that nothing was drawn on since it was shown reads as nothing at all.
				if (data[3] === 0) window.blank = (window.blank ?? 0) + 1;
				return data[3] === 0 && window.seen ? window.seen : (window.seen = data);
			};
			window.apart = (a, b) => a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i])), 0);
			window.trace = (shown) => window.__biskiqWorldQualification[surface].setTracedPresentation(shown);
			/** The picture that is only drawn: without the traced one, which no picture in motion has. */
			window.drawn = async () => {
				window.trace(false);
				for (let i = 0; i < 5; i++) await new Promise((done) => requestAnimationFrame(done));
				const seen = await window.linear();
				window.trace(true);
				return seen;
			};
			/** The displayed picture before tone mapping, a value per channel of every second pixel. */
			window.linear = async () => {
				const { rgba, width, height } = await window.__biskiqCanvasCapture(surface, { mode: 'linear', rgba: true });
				const half = [Math.floor(width / 2), Math.floor(height / 2)];
				const values = new Float32Array(3 * half[0] * half[1]);
				for (let y = 0; y < half[1]; y++)
					for (let x = 0; x < half[0]; x++)
						for (let c = 0; c < 3; c++) values[3 * (y * half[0] + x) + c] = rgba[4 * (2 * y * width + 2 * x) + c];
				const bytes = new Uint8Array(values.buffer);
				let text = '';
				for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
				return { width: half[0], height: half[1], data: btoa(text) };
			};
			window.g4Exhibition.setTurn(surface);
			await window.g4Exhibition.load({ ...base, ...state, revisionId: 'start' });
			window.look(pose);
		},
		[SURFACE, BASE, state, pose],
	);
	if (SURFACE === 'preview') {
		await page.waitForFunction(() => window.__biskiqCanvasView?.('preview'), null, { timeout: 60000 });
		await page.evaluate((pose) => window.look(pose), pose);
	}
	return { page, waited: await settle(page) };
}
async function settle(page) {
	const from = Date.now();
	for (;;) {
		const s = await page.evaluate(() => ({ ...window.state(), why: null }));
		if (s.settled && s.live?.ready) {
			await page.waitForTimeout(1500);
			return Date.now() - from;
		}
		if (Date.now() - from > LIMIT * 1000) {
			const why = JSON.stringify(await page.evaluate(() => window.state().why()), null, 1);
			writeFileSync(`${OUT}/${SURFACE}-never-settled.json`, why);
			throw new Error(`Never settled: see ${SURFACE}-never-settled.json`);
		}
		await page.waitForTimeout(100);
	}
}
/** Waits for the traced picture to be whole, and says whether it got there: it is refined for a while. */
async function traced(page) {
	let [quiet, before] = [Date.now(), null];
	for (const from = quiet; Date.now() - quiet < 4000; ) {
		if (Date.now() - from > 60000) return false;
		const now = await page.evaluate(() => ({ passes: window.passes(), shown: window.state().traced }));
		if (now.passes !== before || !now.shown) quiet = Date.now();
		before = now.passes;
		await page.waitForTimeout(200);
	}
	return true;
}
const picture = ({ width, height, data }) => ({
	width,
	height,
	values: new Float32Array(Uint8Array.from(Buffer.from(data, 'base64')).buffer),
});
const poseAt = (take, t) => ({ ...POSE, eye: take.eye?.(t) ?? POSE.eye });

/**
 * How a picture stands to its reference, and how much of the state before is left in it. `light` cuts
 * pixels at four times the median, so that no highlight decides it; `uncut` has all of them.
 */
function against(seen, ref, old) {
	const lum = ref.values.filter((_, i) => i % 3 === 1).toSorted();
	const most = 4 * lum[lum.length >> 1];
	const cut = (v) => Math.min(most, Math.max(0, v));
	let [left, whole, light, due, all, allDue] = [0, 0, 0, 0, 0, 0];
	const ratios = [];
	for (let i = 0; i < ref.values.length; i++) {
		const [p, r, o] = [cut(seen.values[i]), cut(ref.values[i]), cut(old.values[i])];
		left += (p - r) * (o - r);
		whole += (o - r) ** 2;
		light += p;
		due += r;
		all += seen.values[i];
		allDue += ref.values[i];
		if (i % 3 === 1 && r > 0.02 * most) ratios.push(p / r);
	}
	ratios.sort((a, b) => a - b);
	const at = (q) => +ratios[Math.floor(q * (ratios.length - 1))].toFixed(3);
	return { light: +(light / due).toFixed(4), uncut: +(all / allDue).toFixed(4), old: +(left / whole).toFixed(4), changed: +Math.sqrt(whole / ref.values.length / (most / 4) ** 2).toFixed(4), pixels: [at(0.05), at(0.5), at(0.95)] };
}
/** Red over green of the neutral panel, where the pose of every take but `camera` sees it. */
function panel({ width, height, values }) {
	const sum = [0, 0, 0];
	for (let y = Math.round(0.4 * height); y < 0.6 * height; y++)
		for (let x = Math.round(0.68 * width); x < 0.72 * width; x++) for (let c = 0; c < 3; c++) sum[c] += values[3 * (y * width + x) + c];
	return { redOverGreen: +(sum[0] / sum[1]).toFixed(4), green: sum[1] };
}

/** From rest at the start: all that is left of the start is old. */
async function home(page) {
	await page.evaluate(([state, pose]) => (window.look(pose), window.show(state, 'home')), [{}, POSE]);
	await settle(page);
	await traced(page);
}
/** The picture on screen when a take has run in real time until `t`, with all its history. */
async function inMotion(page, name, take, t) {
	await home(page);
	const table = Array.from({ length: Math.round(200 * t) + 1 }, (_, i) => ({ state: take.at(i / 200), pose: poseAt(take, i / 200) }));
	return picture(
		await page.evaluate(async ([table, name]) => {
			const from = performance.now();
			for (let at = 0, last = -1; last < table.length - 1; ) {
				at = Math.min(table.length - 1, Math.round((performance.now() - from) / 5));
				if (at !== last) {
					await window.show(table[at].state, `${name}-moving-${at}`);
					window.look(table[at].pose);
				}
				last = at;
				await new Promise((done) => requestAnimationFrame(done));
			}
			return window.linear();
		}, [table, name]),
	);
}

/** The limits of `ws7-evidence.md`, frozen before the first run. Whatever fails is named. */
function verdict() {
	const missed = [];
	const must = (what, value, holds) => {
		if (!holds) missed.push(`${what}: ${JSON.stringify(value)}`);
	};
	const three = (v) => Math.abs(v - 1) <= 0.03;
	for (const [name, row] of Object.entries(out.takes)) {
		if (row.picture) {
			if (name === 'camera') must(`${name} pictures p95 ≤ 33.3 ms`, row.picture.p95, row.picture.p95 <= 33.3);
			else if (name !== 'sun') {
				must(`${name} pictures p50 ≤ 50 ms`, row.picture.p50, row.picture.p50 <= 50);
				must(`${name} pictures p95 ≤ 100 ms`, row.picture.p95, row.picture.p95 <= 100);
			}
			must(`${name} no picture without thrown light`, row.unlit, row.unlit === 0);
			must(`${name} no refusal`, row.refused, row.refused.length === 0);
			must(`${name} settles`, row.settledMs, row.settledMs !== null);
			// One step is allowed: the one to settled light. Every other change at rest counts.
			must(`${name} at rest ≤ 4 levels`, row.atRest.unnamed, row.atRest.unnamed.length === 0);
		}
		for (const { t, firstMs, traced, first, settled, moving, panel } of row.frozen ?? []) {
			const at = `${name} ${t}`;
			must(`${at} traced pictures are whole`, traced, traced.every(Boolean));
			must(`${at} first picture`, firstMs, firstMs <= (name === 'sun' ? 2000 : 150));
			must(`${at} first light within 3 %`, first.light, three(first.light));
			must(`${at} first keeps ≤ 5 % of the old`, first.old, Math.abs(first.old) <= 0.05);
			if (moving) must(`${at} light in motion within 3 %`, moving.light, three(moving.light));
			must(`${at} settled light within 1 %`, settled.light, Math.abs(settled.light - 1) <= 0.01);
			must(`${at} settled keeps ≤ 1 % of the old`, settled.old, Math.abs(settled.old) <= 0.01);
			if (name !== 'camera')
				must(`${at} panel colour within 3 %`, panel, three(panel[0] / panel[2]) && three(panel[1] / panel[2]));
		}
	}
	must('no page errors', out.errors.slice(0, 3), out.errors.length === 0);
	must('the start is whole', out.startTraced, out.startTraced);
	return missed;
}

/** Run a take in real time. */
const run = ([name, seconds, film]) => {
	const take = window.take;
	return (async () => {
		const canvas = window.canvasOf();
		const parts = [];
		let recorder = null;
		let stopped = false;
		if (film) {
			recorder = new MediaRecorder(canvas.captureStream(60), { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 16e6 });
			recorder.ondataavailable = (e) => parts.push(e.data);
			recorder.onstop = () => (stopped = true);
			recorder.start();
		}
		const trace = [];
		let [before, last, shown, placed] = [null, performance.now(), null, null];
		const from = last;
		let done = null;
		for (;;) {
			const t = (performance.now() - from) / 1000;
			// The film ends six seconds after the last edit, the watch two seconds after the settled light.
			if (t > seconds + 6 && recorder?.state === 'recording') recorder.stop();
			if (t > seconds && window.state().settled) done ??= t;
			if (t > seconds + 6 && (t > (done ?? Infinity) + 2 || t > seconds + 90)) break;
			const now = Math.min(t, seconds);
			const { state, pose } = take(now);
			const key = JSON.stringify(state);
			const started = performance.now();
			if (key !== shown) await window.show(state, `${name}-${trace.length}`);
			// A camera that is placed again draws a picture, and what rests should rest.
			const place = JSON.stringify(pose);
			if (place !== placed) window.look(pose);
			placed = place;
			shown = key;
			const edit = performance.now() - started;
			await new Promise((done) => requestAnimationFrame(done));
			const s = window.state();
			let change = null;
			if (t > seconds) {
				const data = window.glance();
				if (before) change = window.apart(data, before);
				before = data;
			}
			const at = performance.now();
			trace.push({ t: +(1000 * t).toFixed(0), gap: +(at - last).toFixed(1), edit: +edit.toFixed(1), settled: s.settled, traced: s.traced, frames: s.live?.frames ?? 0, thrown: s.live?.thrown ?? 0, refused: s.live?.refused ?? null, change });
			last = at;
		}
		let data = null;
		if (recorder) {
			while (recorder.state !== 'inactive' || !stopped) await new Promise((done) => setTimeout(done, 50));
			data = await new Promise((done) => {
				const reader = new FileReader();
				reader.onload = () => done(reader.result.split(',')[1]);
				reader.readAsDataURL(new Blob(parts));
			});
		}
		return { trace, data, size: [canvas.width, canvas.height] };
	})();
};
const say = (values) => {
	const v = values.toSorted((a, b) => a - b);
	const at = (q) => v[Math.floor(q * (v.length - 1))] ?? null;
	return { n: v.length, p50: at(0.5), p95: at(0.95), worst: at(1) };
};
const save = () => writeFileSync(`${OUT}/${SURFACE}.json`, JSON.stringify(out, null, 1));

try {
	const started = await open({}, POSE);
	const { page } = started;
	out.coldMs = started.waited;
	out.startTraced = await traced(page);
	const start = picture(await page.evaluate(() => window.linear()));
	const startDrawn = picture(await page.evaluate(() => window.drawn()));
	await settle(page);
	for (const name of names) {
		const take = TAKE[name];
		const row = (out.takes[name] = {});
		if (PART.includes('film')) {
			// The page has the take as a table of its states, 5 ms apart.
			const table = Array.from({ length: Math.round(200 * take.seconds) + 1 }, (_, i) => ({ state: take.at(i / 200), pose: poseAt(take, i / 200) }));
			await page.evaluate((table) => (window.take = (t) => table[Math.min(table.length - 1, Math.round(200 * t))]), table);
			await page.evaluate(() => (window.blank = 0));
			const { trace, data, size } = await page.evaluate(run, [name, take.seconds, FILM !== '0']);
			if (data) writeFileSync(`${OUT}/${SURFACE}-${name}.webm`, Buffer.from(data, 'base64'));
			const moving = trace.slice(1).filter((e) => e.t < 1000 * take.seconds);
			const rest = trace.filter((e) => e.t >= 1000 * take.seconds);
			// The step to another kind of light: the settled drawn one, or a pass of the traced view.
			const kind = (e) => `${e.settled}|${e.traced}`;
			const [steady, steps] = [[], []];
			const settling = rest.findIndex((e) => e.settled);
			const unnamed = [];
			for (const [i, e] of rest.entries()) {
				if (e.change === null) continue;
				const own = [rest[i - 1], rest[i + 1]].some((o) => o && kind(o) !== kind(e));
				(own ? steps : steady).push(e.change);
				if (e.change > 4 && Math.abs(i - settling) > 1) unnamed.push([e.t, e.change]);
			}
			Object.assign(row, {
				size,
				/** Looks at a canvas that had drawn nothing since the last one. At rest that is as it should be. */
				blank: await page.evaluate(() => window.blank ?? 0),
				/** The one that waits for what was at rest to start again: counted apart. */
				firstPictureMs: trace[0].gap,
				picture: say(moving.map((e) => e.gap)),
				edit: say(moving.map((e) => e.edit)),
				unlit: moving.filter((e) => !(e.settled || e.thrown > 0)).length,
				refused: [...new Set(trace.map((e) => e.refused).filter(Boolean))],
				settledMs: rest.find((e) => e.settled)?.t - 1000 * take.seconds || null,
				atRest: { ...say(steady), over4: steady.filter((v) => v > 4).length, steps, unnamed },
				trace,
			});
			console.log(SURFACE, name, 'film', JSON.stringify({ ...row, trace: undefined }));
		}
		if (PART.includes('frozen')) {
			row.frozen = [];
			for (const t of take.frozen) {
				// From rest at the start, then straight to the state: all that is left of the start is old.
				await home(page);
				const pose = poseAt(take, t);
				const state = take.at(t);
				const first = await page.evaluate(async ([state, pose, t]) => {
					// From the drawn view at rest, so that the traced one that goes away is no other picture.
					window.trace(false);
					for (let i = 0; i < 10; i++) await new Promise((done) => requestAnimationFrame(done)), window.glance();
					const rest = window.glance();
					const from = performance.now();
					if (Object.keys(state).length) await window.show(state, `frozen-${t}`);
					window.look(pose);
					// The first picture that is another one. A new Sky is worked out before its light shows.
					const sky = window.state().sky;
					const other = (now) => window.apart(now, rest) > 8 && !('localHour' in state && window.state().sky === sky);
					for (;;) {
						await new Promise((done) => requestAnimationFrame(done));
						if (other(window.glance()) || performance.now() - from > 20000) break;
					}
					const ms = performance.now() - from;
					const picture = await window.linear();
					window.trace(true);
					return { ms, picture };
				}, [state, pose, t]);
				const settledMs = await settle(page);
				const whole = [await traced(page)];
				const last = picture(await page.evaluate(() => window.linear()));
				await page.screenshot({ path: `${OUT}/${SURFACE}-${name}-${t}.png`, clip: { x: SURFACE === 'stage' ? 0 : 960, y: 0, width: 960, height: 600 } });
				// The reference has no part of the take in its past.
				const fresh = await open(state, pose);
				whole.push(await traced(fresh.page));
				const ref = picture(await fresh.page.evaluate(() => window.linear()));
				await fresh.page.screenshot({ path: `${OUT}/${SURFACE}-${name}-${t}-ref.png`, clip: { x: SURFACE === 'stage' ? 0 : 960, y: 0, width: 960, height: 600 } });
				const refDrawn = picture(await fresh.page.evaluate(() => window.drawn()));
				await fresh.page.close();
				const moving = await inMotion(page, name, take, t);
				const seen = picture(first.picture);
				const entry = {
					t,
					firstMs: +first.ms.toFixed(0),
					settledMs,
					traced: whole,
					moving: moving && against(moving, ref, start),
					movingToDrawn: moving && against(moving, refDrawn, startDrawn),
					first: against(seen, ref, start),
					firstToDrawn: against(seen, refDrawn, startDrawn),
					settled: against(last, ref, start),
					panel: [panel(seen), panel(last), panel(ref), panel(refDrawn)].map((p) => p.redOverGreen),
				};
				for (const [part, { values }] of Object.entries({ first: seen, settled: last, ref, refDrawn })) writeFileSync(`${OUT}/${SURFACE}-${name}-${t}-${part}.f32`, new Uint8Array(values.buffer));
				row.frozen.push(entry);
				console.log(SURFACE, name, t, JSON.stringify(entry));
				save();
			}
		}
		await page.evaluate(([state, pose]) => (window.look(pose), window.show(state, 'home')), [{}, POSE]);
		await settle(page);
		save();
	}
	if (PART.includes('gesture')) {
		if (SURFACE !== 'stage') throw new Error('Only the Stage has gestures.');
		await traced(page);
		out.gesture = {};
		const brass = move('exhibit-brass-form', [-0.2, 0, 0]);
		for (const [name, seconds, solved] of [['press', 2.5], ['drop', 90, true], ['click', 1.5], ['hour', 6], ['accept', 90, true]]) {
			const seen = await page.evaluate(async ([name, seconds, solved, state]) => {
				const { hold, draftHour } = window.g4Exhibition;
				if (name === 'press') hold(true);
				if (name === 'drop') await window.show(state, name), hold(false);
				if (name === 'click') hold(true), setTimeout(() => hold(false), 300);
				if (name === 'accept') draftHour(null), await window.show({ ...state, localHour: 9.6 }, name);
				const from = performance.now();
				const [pictures, had] = [[], window.state().solves];
				let before = window.glance();
				for (let t = 0; t < seconds; ) {
					if (name === 'hour' && t < 4) draftHour(8.2 + (1.4 * t) / 4);
					await new Promise((done) => requestAnimationFrame(done));
					t = (performance.now() - from) / 1000;
					const now = window.glance();
					const s = window.state();
					const mean = now.reduce((sum, v, i) => sum + (i % 4 < 3 ? v : 0), 0) / (0.75 * now.length);
					pictures.push({ t: +(1000 * t).toFixed(0), mean: +mean.toFixed(2), change: window.apart(now, before), settled: s.settled, traced: s.traced });
					before = now;
					if (solved && s.settled && s.traced && t > 4) break;
				}
				return { pictures, solves: window.state().solves - had };
			}, [name, seconds, solved ?? false, brass]);
			const drawn = seen.pictures;
			const changed = drawn.filter((p) => p.change > 1);
			const row = (out.gesture[name] = {
				firstChangeMs: changed[0]?.t ?? null,
				changes: changed.length,
				/** How far the mean level of a picture falls below both of its neighbours. */
				darkest: Math.max(0, ...drawn.slice(1, -1).map((p, i) => +Math.min(drawn[i].mean - p.mean, drawn[i + 2].mean - p.mean).toFixed(2))),
				unsettled: drawn.filter((p) => !p.settled).length,
				settledMs: drawn.find((p) => p.settled)?.t ?? null,
				solves: seen.solves,
				pictures: drawn,
			});
			await page.screenshot({ path: `${OUT}/${SURFACE}-gesture-${name}.png`, clip: { x: 0, y: 0, width: 960, height: 600 } });
			console.log(SURFACE, 'gesture', name, JSON.stringify({ ...row, pictures: drawn.length }));
			save();
		}
	}
} finally {
	out.missed = verdict();
	save();
	console.log(out.missed.length ? `MISSED ${out.missed.length}\n${out.missed.join('\n')}` : 'All limits are met.');
	process.exitCode = out.missed.length ? 1 : 0;
	if (out.errors.length) console.log('errors', out.errors.length, [...new Set(out.errors)].slice(0, 5));
	await browser.close();
	await server.close();
}
