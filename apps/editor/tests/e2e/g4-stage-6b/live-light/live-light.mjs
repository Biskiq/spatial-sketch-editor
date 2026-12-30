// Lamps that change in the mounted exhibition: how soon their light follows, and how close it comes
// to the solve that takes over. Texel by texel, on the very banks that surfaces read.
//
//   OUT=<folder> [STEPS=dim,nudge,jump,undo] [LOAD='{"lampShadows":true}'] node live-light.mjs
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ed = fileURLToPath(new URL('../../../..', import.meta.url)).replace(/\/$/, '');
const { OUT, STEPS = 'dim,nudge,jump,undo', LOAD = '{"lampShadows":true}', LIMIT = '120' } = process.env;
if (!OUT) throw new Error('OUT is needed.');
mkdirSync(OUT, { recursive: true });
const req = createRequire(ed + '/package.json');
const { createServer } = await import(req.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));
const { chromium } = req('playwright');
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
const lamp = 'gallery-light-centre';
const EDITS = {
	dim: { lampGain: 0.5 },
	nudge: { moved: { id: lamp, by: [0.1, 0, 0] } },
	jump: { moved: { id: lamp, by: [2, -0.8, -2] } },
	undo: {},
	wall: { moved: { id: 'gallery-screen', by: [0, 0, -1.4] } },
	push: { moved: { id: 'gallery-bench-centre', by: [0.5, 0, 0] } },
	turn: { moved: { id: 'gallery-screen', turn: [0, 0.5, 0] } },
	tip: { moved: { id: 'gallery-bench-centre', by: [0, 0.6, 0], turn: [0.3, 0.8, 0] } },
	stretch: { moved: { id: 'gallery-screen', by: [0, 0.2, 0], size: { width: 1.4, height: 1.18, depth: 2 } } },
	panel: { moved: { id: 'gallery-panel', by: [0.8, -0.4, 0.6], turn: [0.3, 0, 0] } },
	'panel-dim': { panel: 0.4 },
	repaint: { paint: true },
	hour: { localHour: 11 },
	dusk: { localHour: 19.5 },
	sky: { skyGain: 1.5 },
};
for (const name of STEPS.split(','))
	if (name !== 'undo' && !(name in EDITS)) throw new Error(`No step ${name}; there are ${Object.keys(EDITS).join(', ')}, undo.`);
/** Edits of other things than lamps. */
const PHASES = {
	'p-dim': { lampGain: 0.5 },
	bench: { moved: { id: 'gallery-bench-centre', by: [0.5, 0, 0] } },
	orb: { moved: { id: 'exhibit-glass-orb', by: [0.1, 0, 0] } },
	back: {},
	'p-paint': { paint: true },
	'p-hour': { localHour: 11 },
	'p-sky': { skyGain: 1.5 },
};
/** Drags: what is moved, for how long, and after which time the hand rests as long as it moved. */
const DRAGS = {
	drag: { id: lamp, seconds: 3 },
	'screen-drag': { id: 'gallery-screen', seconds: 3 },
	'stop-and-go': { id: 'gallery-screen', seconds: 24, rests: 12 },
	'lamp-stop-and-go': { id: lamp, seconds: 9, rests: 3 },
};
/** Frames after an edit whose light is kept. */
const KEEP = [1, 2, 4, 8, 16];
const out = { steps: [], errors: [] };
try {
	const page = await browser.newPage({ viewport: { width: 1920, height: 600 } });
	page.on('console', (m) => ['error', 'warning'].includes(m.type()) && out.errors.push(m.text().slice(0, 900)));
	page.on('pageerror', (e) => out.errors.push(String(e).slice(0, 900)));
	await page.addInitScript((KEEP) => {
		const seen = (window.liveSeen = { settled: [], frames: [], kept: [], edit: 0, frame: 0, shown: new Map(), decode: {} });
		const { writeBuffer, submit } = GPUQueue.prototype;
		const { copyBufferToTexture } = GPUCommandEncoder.prototype;
		const { createBuffer } = GPUDevice.prototype;
		const devices = new WeakMap();
		const clocks = new WeakMap();
		const timedEncoders = new WeakSet();
		const { createCommandEncoder } = GPUDevice.prototype;
		const { beginComputePass } = GPUCommandEncoder.prototype;
		const deviceOf = new WeakMap();
		GPUDevice.prototype.createCommandEncoder = function (...args) {
			const encoder = createCommandEncoder.apply(this, args);
			deviceOf.set(encoder, this);
			return encoder;
		};
		GPUCommandEncoder.prototype.beginComputePass = function (descriptor) {
			const clock = clocks.get(deviceOf.get(this));
			if (!clock || descriptor?.timestampWrites || timedEncoders.has(this)) return beginComputePass.call(this, descriptor);
			timedEncoders.add(this);
			return beginComputePass.call(this, { ...descriptor, timestampWrites: { querySet: clock.set, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } });
		};
		for (const name of ['requestDevice']) {
			const before = GPUAdapter.prototype[name];
			GPUAdapter.prototype[name] = async function (...args) {
				// Clocks on the GPU, for what the frames themselves cost there.
				const timed = this.features.has('timestamp-query');
				if (timed) args[0] = { ...args[0], requiredFeatures: [...(args[0]?.requiredFeatures ?? []), 'timestamp-query'] };
				const device = await before.apply(this, args);
				if (timed) clocks.set(device, { set: device.createQuerySet({ type: 'timestamp', count: 2 }), resolved: createBuffer.call(device, { size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) });
				devices.set(device.queue, device);
				return device;
			};
		}
		/** What the live buffers hold now, read when the GPU gets there. */
		const keep = (queue, label, before = seen.decode) => {
			const device = devices.get(queue);
			if (!device || seen.shown.size === 0) return;
			const encoder = device.createCommandEncoder();
			const parts = [...seen.shown].map(([part, source]) => {
				const staging = createBuffer.call(device, { size: source.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
				encoder.copyBufferToBuffer(source, 0, staging, 0, source.size);
				return [part, staging];
			});
			submit.call(queue, [encoder.finish()]);
			const entry = { edit: seen.edit, label, at: performance.now(), parts: {}, decode: { ...before } };
			seen.kept.push(entry);
			entry.ready = Promise.all(parts.map(async ([part, staging]) => {
				await staging.mapAsync(GPUMapMode.READ);
				entry.parts[part] = new Uint16Array(staging.getMappedRange().slice(0));
				staging.destroy();
			}));
		};
		// An engine that ends takes its banks with it: what they showed last is kept before that.
		const { destroy } = GPUBuffer.prototype;
		GPUBuffer.prototype.destroy = function () {
			if ([...seen.shown.values()].includes(this)) {
				keep(seen.queue, 'last');
				seen.shown = new Map();
			}
			return destroy.call(this);
		};
		let part = null;
		GPUQueue.prototype.writeBuffer = function (buffer, offset, data, ...rest) {
			if (part && data instanceof Uint16Array) {
				if (part.name === 'sites') keep(this, 'last', seen.last);
				seen.settled.push({ edit: seen.edit, at: performance.now(), part: part.name, decode: part.decode, values: data.slice() });
				part = null;
			} else if (data instanceof Uint32Array && data.length === 8 && ((data[1] === 64 && data[2] === 128) || (data[1] === 9 && data[2] === 0 && data[3] === 0))) {
				const [kept, encode, least] = new Float32Array(data.buffer, data.byteOffset, 8).subarray(4);
				const name = data[1] === 64 ? 'sites' : 'charts';
				if (least < 0) {
					// What is hidden of area lamps.
					seen.decode[`veil-${name}`] = 1 / encode;
					return writeBuffer.call(this, buffer, offset, data, ...rest);
				}
				part = { name, decode: 1 };
				part.decode = kept / encode;
				// A new solve brings its own, and the frame before it had another.
				if (part.name === 'sites') seen.last = { ...seen.decode };
				seen.decode[part.name] = 1 / encode;
				if (part.name === 'sites') seen.fresh = true;
			}
			return writeBuffer.call(this, buffer, offset, data, ...rest);
		};
		// The settled bank of what is hidden of area lamps, out of the texture that holds all banks.
		const { writeTexture } = GPUQueue.prototype;
		GPUQueue.prototype.writeTexture = function (to, data, layout, size) {
			const height = size.height ?? size[1];
			if (data instanceof Uint16Array && (size.width ?? size[0]) === 128 && height % 5 === 0 && height > 200)
				seen.banks = { data, height };
			return writeTexture.call(this, to, data, layout, size);
		};
		let live = false;
		GPUCommandEncoder.prototype.copyBufferToTexture = function (from, to, size) {
			if (from.bytesPerRow === 1024) {
				if (!live) seen.shown = new Map();
				live = true;
				const clock = clocks.get(deviceOf.get(this));
				if (clock && timedEncoders.has(this) && seen.shown.size === 0) {
					const read = createBuffer.call(deviceOf.get(this), { size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
					this.resolveQuerySet(clock.set, 0, 2, clock.resolved, 0);
					this.copyBufferToBuffer(clock.resolved, 0, read, 0, 16);
					seen.read = read;
				}
				seen.shown.set(['sites', 'charts', 'veil-sites', 'veil-charts'][seen.shown.size], from.buffer);
			}
			return copyBufferToTexture.call(this, from, to, size);
		};
		GPUQueue.prototype.submit = function (buffers) {
			const result = submit.call(this, buffers);
			if (live) {
				seen.queue = this;
				live = false;
				seen.frame += 1;
				const row = { edit: seen.edit, frame: seen.frame, at: performance.now() };
				seen.frames.push(row);
				const { read } = seen;
				seen.read = null;
				if (read)
					read.mapAsync(GPUMapMode.READ).then(() => {
						const [a, b] = new BigUint64Array(read.getMappedRange());
						row.gpu = Number(b - a) / 1e6;
						read.destroy();
					});
				this.onSubmittedWorkDone().then(() => (row.done = performance.now()));
				if (KEEP.includes(seen.frame)) keep(this, `frame ${seen.frame}`);
			}
			return result;
		};
	}, KEEP);
	await page.goto(server.resolvedUrls.local[0] + 'tests/e2e/g4-stage-6b/mounted.html?backend=webgpu');
	await page.waitForFunction(() => window.g4Exhibition?.load, null, { timeout: 60000 });
	const live = () => page.evaluate(() => window.__biskiqWorldQualification?.stage?.snapshot()?.skylight ?? null);
	const until = async (what, test, limit = Math.max(90, +LIMIT)) => {
		const from = Date.now();
		for (;;) {
			const s = await live();
			if (s && test(s)) return s;
			if (Date.now() - from > limit * 1000) throw new Error(`${what}: ${JSON.stringify({ live: s?.live, bounce: s?.bounce })}`);
			await page.waitForTimeout(50);
		}
	};
	const base = { ...JSON.parse(LOAD), preview: false };
	// Only ordinary light is measured here, so nothing else runs beside it.
	if (process.env.G3 !== '1') await page.evaluate(() => (globalThis.__biskiqHoldG3 = true));
	const started = Date.now();
	await page.evaluate((options) => {
		window.g4Exhibition.setTurn('stage');
		return window.g4Exhibition.load({ revisionId: 'live-0', ...options });
	}, base);
	await page.evaluate(() => window.g4Exhibition.setNamedPose('gallery'));
	// Light that glass throws and surfaces send on is settled in a bank of its own. This compares the other light.
	await page.evaluate(() => window.__biskiqWorldQualification.stage.setCausticNavigationPresentation(true, false));
	const first = await until('ready', (s) => s.live?.ready || s.live?.refused);
	out.ready = { ms: Date.now() - started, live: first.live, settledMs: first.bounce.settledMs };
	console.log(JSON.stringify(out.ready));
	await page.evaluate(() => (window.liveSeen.layouts = [(window.__biskiqWorldQualification.stage.displayLayout()?.charts?.charts ?? []).map(({ anchor, edgeU, edgeV, normal, width, height, offset }) => ({ id: [anchor, edgeU, edgeV, normal].flat().map((v) => v.toFixed(5)).join() + `|${width}|${height}`, offset, size: width * height }))]));
	if (!first.live.ready) throw new Error(first.live.refused);
	let n = 0;
	for (const name of STEPS.split(',')) {
		if (PHASES[name]) {
			// When light goes and comes, for edits that only a solve answers.
			const phases = await page.evaluate(async ([options, limit]) => {
				const read = () => {
					const v = window.__biskiqWorldQualification.stage.snapshot();
					const s = v.skylight;
					return { sky: s.installed?.level ?? 'none', hour: s.installed?.key?.length ? s.installed.key.split('|').slice(-1)[0].slice(0, 12) : null, d1: s.bounce.installed ? 'fine' : s.bounce.provisional ? 'coarse' : 'none', live: s.live?.ready ?? false, refused: s.live?.refused, frames: s.live?.frames, epoch: v.epochKey?.slice(-60), running: v.caustic?.running ?? null, caustic: v.caustic?.lastStatus ?? null };
				};
				const from = performance.now();
				const seen = [[0, read()]];
				await window.g4Exhibition.load(options);
				let last = JSON.stringify(seen[0][1]);
				let done = null;
				while (performance.now() - from < limit * 1000) {
					const now = read();
					if (JSON.stringify(now) !== last) { seen.push([Math.round(performance.now() - from), now]); last = JSON.stringify(now); done = null; }
					if (seen.length > 1 && now.d1 === 'fine' && now.live && !now.running) { done ??= performance.now(); if (performance.now() - done > 1500) break; }
					await new Promise((r) => setTimeout(r, 10));
				}
				return seen;
			}, [{ ...base, revisionId: `phase-${++n}`, edit: true, ...PHASES[name] }, Number(LIMIT)]);
			console.log(name);
			for (const [ms, state] of phases) console.log('  ', ms, JSON.stringify(state));
			out.steps.push({ name, phases });
			continue;
		}
		if (DRAGS[name]) {
			// Something is moved for some seconds, as often as pictures come.
			const cdp = process.env.PROFILE ? await page.context().newCDPSession(page) : null;
			await cdp?.send('Profiler.enable');
			await cdp?.send('Profiler.start');
			const drag = await page.evaluate(async ([base, { id, seconds, rests }, n]) => {
				const seen = window.liveSeen;
				seen.edit = n;
				seen.frame = 1000;
				const gaps = [];
				const edits = [];
				/** Pictures without any light of the solve, and the reasons that came with them. */
				let dark = 0;
				const refused = new Set();
				const from = performance.now();
				let last = from;
				while (performance.now() - from < seconds * 1000) {
					const t = (performance.now() - from) / 1000;
					const edit = performance.now();
					// A hand that stops for a while lets a solve land in the middle of the drag.
					if (rests && t % rests > rests / 2) {
						await new Promise(requestAnimationFrame);
						last = performance.now();
						continue;
					}
					await window.g4Exhibition.load({ ...base, revisionId: `drag-${n}-${gaps.length}`, edit: true, moved: { id, by: [Math.sin(2 * t), 0, Math.cos(2 * t) - 1] } });
					edits.push(performance.now() - edit);
					await new Promise(requestAnimationFrame);
					gaps.push(performance.now() - last);
					last = performance.now();
					const { live, bounce } = window.__biskiqWorldQualification.stage.snapshot().skylight;
					if (!bounce.installed && !live.ready) dark++;
					if (live.refused) refused.add(live.refused);
				}
				await new Promise((r) => setTimeout(r, 1000));
				const say = (list) => { const a = list.toSorted((x, y) => x - y); const at = (q) => +a[Math.min(a.length - 1, Math.floor(q * a.length))]?.toFixed(1); return { n: a.length, p50: at(0.5), p95: at(0.95), most: at(1) }; };
				const frames = seen.frames.filter((f) => f.edit === n && f.at < last);
				return { dark, refused: [...refused], gap: say(gaps), edit: say(edits), live: say(frames.map((f) => f.done - f.at)), gpu: say(frames.flatMap((f) => (f.gpu === undefined ? [] : [f.gpu]))) };
			}, [base, DRAGS[name], ++n]);
			console.log(name, JSON.stringify(drag));
			if (cdp) writeFileSync(`${OUT}/${name}.cpuprofile`, JSON.stringify((await cdp.send('Profiler.stop')).profile));
			out.steps.push({ name, ...drag });
			const quiet = Date.now();
			await until('ready after drag', (s) => s.bounce.installed && !s.bounce.provisional && Date.now() - quiet > 1500);
			continue;
		}
		const at = await page.evaluate(async ([options, n]) => {
			const seen = window.liveSeen;
			seen.edit = n;
			seen.frame = 0;
			const from = performance.now();
			await window.g4Exhibition.load(options);
			return { from, loaded: performance.now() };
		}, [{ ...base, revisionId: `live-${++n}`, edit: true, ...EDITS[name] }, n]);
		const before = Date.now();
		while (!(await page.evaluate((n) => window.liveSeen.settled.some((s) => s.edit === n), n))) {
			if (Date.now() - before > +LIMIT * 1000) throw new Error(`${name} never settled: ${JSON.stringify((await live())?.live)}`);
			await page.waitForTimeout(100);
		}
		await until('rest', (s) => !s.bounce.provisional && s.bounce.installed);
		await page.waitForTimeout(+(process.env.REST ?? 1500));
		const row = await page.evaluate(async ([n, at]) => {
			const seen = window.liveSeen;
			await Promise.all(seen.kept.map((k) => k.ready));
			const half = (h) => {
				const e = (h >> 10) & 31;
				const f = h & 1023;
				return (h & 0x8000 ? -1 : 1) * (e === 0 ? f * 2 ** -24 : (1 + f / 1024) * 2 ** (e - 15));
			};
			// A solve may lay its charts out anew: those that lie at one place are compared with each other.
			seen.layouts ??= [];
			seen.layouts[n] = (window.__biskiqWorldQualification.stage.displayLayout()?.charts?.charts ?? []).map(({ anchor, edgeU, edgeV, normal, width, height, offset }) => ({ id: [anchor, edgeU, edgeV, normal].flat().map((v) => v.toFixed(5)).join() + `|${width}|${height}`, offset, size: width * height }));
			const texels = [];
			if (seen.layouts[n - 1]) {
				const old = new Map(seen.layouts[n - 1].map((c) => [c.id, c]));
				for (const c of seen.layouts[n]) for (let k = 0, from = old.get(c.id); from && k < 9 * c.size; k++) texels.push([4 * (9 * c.offset + k), 4 * (9 * from.offset + k)]);
			}
			const placesOf = (part) => (part.endsWith('charts') && texels.length ? texels : Array.from({ length: now[part].values.length / 4 }, (_, i) => [4 * i, 4 * i]));
			const banks = (edit) => Object.fromEntries(['sites', 'charts'].map((part) => [part, seen.settled.findLast((s) => s.edit <= edit && s.part === part)]));
			const [was, now] = [banks(n - 1), banks(n)];
			const veils = seen.kept.filter((k) => k.edit === n && k.parts['veil-charts']);
			if (seen.banks && now.charts) {
				const { data, height } = seen.banks;
				const bank = data.length / 5;
				const values = data.slice(2 * bank, 2 * bank + now.charts.values.length);
				// Its scale is a power of two, which the light itself tells.
				const sum = (list) => list.reduce((s, h, i) => s + (i % 4 < 3 ? Math.abs(half(h)) : 0), 0);
				const last = veils.at(-1);
				if (last) {
					const ratio = (sum(last.parts['veil-charts'].subarray(0, values.length)) * last.decode['veil-charts']) / sum(values);
					const off = Math.abs(Math.log2(ratio) - Math.round(Math.log2(ratio)));
					// Light that is wrong by nearly a power of two would pass for another scale.
					if (off > 0.1) throw new Error(`Hidden light stands to the solve as ${ratio}, which is no scale.`);
					now['veil-charts'] = { values, decode: 2 ** Math.round(Math.log2(ratio)), height };
				}
			}
			/** \`a\` against the solve: overall light, and texels that are bright and dark apart. */
			const against = (a, scale, part) => {
				const { values, decode } = now[part];
				let [sumA, sumB] = [0, 0];
				const places = placesOf(part);
				for (const [i, j] of places) for (let c = 0; c < 3; c++) { sumA += half(a[j + c]) * scale; sumB += half(values[i + c]) * decode; }
				const mean = Math.abs(sumB) / (3 * places.length);
				const [bright, dark, changed] = [[], [], []];
				const before = was[part] ?? null;
				for (const [i, j] of places) {
					let [d, s] = [0, 0];
					for (let c = 0; c < 3; c++) { const v = half(values[i + c]) * decode; d = Math.max(d, Math.abs(half(a[j + c]) * scale - v)); s = Math.max(s, Math.abs(v)); }
					if (s > 0.05 * mean) bright.push(d / s);
					// Texels that the edit made differ by more than one part in a hundred: what following is for.
					if (before && s > 0.05 * mean && [0, 1, 2].some((c) => Math.abs(half(before.values[j + c]) * before.decode - half(values[i + c]) * decode) > 0.01 * s)) changed.push(d / s);
					if (s <= 0.05 * mean) dark.push(d / mean);
				}
				const at = (list, share) => (list.sort((x, y) => x - y), +(list[Math.min(list.length - 1, Math.floor(share * list.length))] ?? 0).toExponential(2));
				const say = (list) => ({ n: list.length, p50: at(list, 0.5), p99: at(list, 0.99), most: at(list, 1) });
				return { light: +(sumA / sumB).toFixed(5), bright: say(bright), changed: say(changed), dark: say(dark) };
			};
			const rows = [];
			for (const part of ['sites', 'charts', 'veil-charts']) {
				if (!now[part]) continue;
				if (was[part]) rows.push({ part, label: 'solve before', ...against(was[part].values, was[part].decode, part) });
				for (const k of seen.kept) if (k.edit === n && k.parts[part]) rows.push({ part, label: k.label, ...against(k.parts[part], k.decode[part], part) });
			}
			/** Every solve that came, with a sum that tells one from another. */
			const solves = seen.settled.filter((s) => s.edit === n && s.part === 'charts').map((s) => ({ ms: Math.round(s.at - at.loaded), sum: s.values.reduce((sum, h, i) => sum + (i % 4 < 3 ? half(h) * s.decode : 0), 0) }));
			const frames = seen.frames.filter((f) => f.edit === n && f.at < now.sites.at);
			seen.kept = [];
			return {
				rows,
				solves,
				loadMs: at.loaded - at.from,
				firstMs: frames[0] ? frames[0].done - at.loaded : null,
				frames: frames.length,
				doneMs: frames.map((f) => +(f.done - f.at).toFixed(1)),
				gpuMs: frames.map((f) => +(f.gpu ?? 0).toFixed(1)),
				settledMs: now.sites.at - at.loaded,
			};
		}, [n, at]);
		const { rows, ...clocks } = row;
		out.steps.push({ name, ...row, live: (await live()).live });
		console.log(name, JSON.stringify(clocks));
		for (const r of rows) console.log('  ', JSON.stringify(r));
		await until('ready again', (s) => s.live?.ready || s.live?.refused);
		await page.waitForTimeout(300);
	}
} finally {
	writeFileSync(`${OUT}/live-light.json`, JSON.stringify(out, null, 1));
	if (out.errors.length) console.log('errors', out.errors.length, [...new Set(out.errors)].slice(0, 6));
	await browser.close();
	await server.close();
}
