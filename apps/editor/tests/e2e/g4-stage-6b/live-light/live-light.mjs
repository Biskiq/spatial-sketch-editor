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
};
/** Frames after an edit whose light is kept. */
const KEEP = [1, 2, 4, 8, 16];
const out = { steps: [], errors: [] };
try {
	const page = await browser.newPage({ viewport: { width: 1920, height: 600 } });
	page.on('console', (m) => ['error', 'warning'].includes(m.type()) && out.errors.push(m.text().slice(0, 900)));
	page.on('pageerror', (e) => out.errors.push(String(e).slice(0, 900)));
	await page.addInitScript((KEEP) => {
		const seen = (window.liveSeen = { settled: [], frames: [], kept: [], edit: 0, frame: 0, shown: new Map() });
		const { writeBuffer, submit } = GPUQueue.prototype;
		const { copyBufferToTexture } = GPUCommandEncoder.prototype;
		const { createBuffer } = GPUDevice.prototype;
		const devices = new WeakMap();
		for (const name of ['requestDevice']) {
			const before = GPUAdapter.prototype[name];
			GPUAdapter.prototype[name] = async function (...args) {
				const device = await before.apply(this, args);
				devices.set(device.queue, device);
				return device;
			};
		}
		/** What the live buffers hold now, read when the GPU gets there. */
		const keep = (queue, label) => {
			const device = devices.get(queue);
			if (!device || seen.shown.size === 0) return;
			const encoder = device.createCommandEncoder();
			const parts = [...seen.shown].map(([part, source]) => {
				const staging = createBuffer.call(device, { size: source.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
				encoder.copyBufferToBuffer(source, 0, staging, 0, source.size);
				return [part, staging];
			});
			submit.call(queue, [encoder.finish()]);
			const entry = { edit: seen.edit, label, at: performance.now(), parts: {} };
			seen.kept.push(entry);
			entry.ready = Promise.all(parts.map(async ([part, staging]) => {
				await staging.mapAsync(GPUMapMode.READ);
				entry.parts[part] = new Uint16Array(staging.getMappedRange().slice(0));
				staging.destroy();
			}));
		};
		let part = null;
		GPUQueue.prototype.writeBuffer = function (buffer, offset, data, ...rest) {
			if (part && data instanceof Uint16Array) {
				if (part.name === 'sites') keep(this, 'last');
				seen.settled.push({ edit: seen.edit, at: performance.now(), part: part.name, decode: part.decode, values: data.slice() });
				part = null;
			} else if (data instanceof Uint32Array && data.length === 8 && ((data[1] === 64 && data[2] === 128) || (data[1] === 9 && data[2] === 0 && data[3] === 0))) {
				part = { name: data[1] === 64 ? 'sites' : 'charts', decode: new Float32Array(data.buffer, data.byteOffset, 8)[4] };
				if (part.name === 'sites') seen.fresh = true;
			}
			return writeBuffer.call(this, buffer, offset, data, ...rest);
		};
		let live = false;
		GPUCommandEncoder.prototype.copyBufferToTexture = function (from, to, size) {
			if (from.bytesPerRow === 1024) {
				if (!live) seen.shown = new Map();
				live = true;
				seen.shown.set(to.origin?.[1] || seen.shown.size ? 'charts' : 'sites', from.buffer);
			}
			return copyBufferToTexture.call(this, from, to, size);
		};
		GPUQueue.prototype.submit = function (buffers) {
			const result = submit.call(this, buffers);
			if (live) {
				live = false;
				seen.frame += 1;
				const row = { edit: seen.edit, frame: seen.frame, at: performance.now() };
				seen.frames.push(row);
				this.onSubmittedWorkDone().then(() => (row.done = performance.now()));
				if (KEEP.includes(seen.frame)) keep(this, `frame ${seen.frame}`);
			}
			return result;
		};
	}, KEEP);
	await page.goto(server.resolvedUrls.local[0] + 'tests/e2e/g4-stage-6b/mounted.html?backend=webgpu');
	await page.waitForFunction(() => window.g4Exhibition?.load, null, { timeout: 60000 });
	const live = () => page.evaluate(() => window.__biskiqWorldQualification?.stage?.snapshot()?.skylight ?? null);
	const until = async (what, test) => {
		const from = Date.now();
		for (;;) {
			const s = await live();
			if (s && test(s)) return s;
			if (Date.now() - from > +LIMIT * 1000) throw new Error(`${what}: ${JSON.stringify({ live: s?.live, bounce: s?.bounce })}`);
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
	const first = await until('ready', (s) => s.live?.ready || s.live?.refused);
	out.ready = { ms: Date.now() - started, live: first.live, settledMs: first.bounce.settledMs };
	console.log(JSON.stringify(out.ready));
	if (!first.live.ready) throw new Error(first.live.refused);
	let n = 0;
	for (const name of STEPS.split(',')) {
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
			const banks = (edit) => Object.fromEntries(['sites', 'charts'].map((part) => [part, seen.settled.findLast((s) => s.edit <= edit && s.part === part)]));
			const [was, now] = [banks(n - 1), banks(n)];
			/** \`a\` against the solve: overall light, and texels that are bright and dark apart. */
			const against = (a, scale, part) => {
				const { values, decode } = now[part];
				let [sumA, sumB] = [0, 0];
				for (let i = 0; i < values.length; i++) if (i % 4 < 3) { sumA += half(a[i]) * scale; sumB += half(values[i]) * decode; }
				const mean = sumB / (0.75 * values.length);
				const [bright, dark] = [[], []];
				for (let i = 0; i < values.length; i += 4) {
					let [d, s] = [0, 0];
					for (let c = 0; c < 3; c++) { const v = half(values[i + c]) * decode; d = Math.max(d, Math.abs(half(a[i + c]) * scale - v)); s = Math.max(s, v); }
					if (s > 0.05 * mean) bright.push(d / s);
					else dark.push(d / mean);
				}
				const at = (list, share) => (list.sort((x, y) => x - y), +(list[Math.min(list.length - 1, Math.floor(share * list.length))] ?? 0).toExponential(2));
				const say = (list) => ({ n: list.length, p50: at(list, 0.5), p99: at(list, 0.99), most: at(list, 1) });
				return { light: +(sumA / sumB).toFixed(5), bright: say(bright), dark: say(dark) };
			};
			const rows = [];
			for (const part of ['sites', 'charts']) {
				if (!now[part]) continue;
				if (was[part]?.values.length === now[part].values.length) rows.push({ part, label: 'solve before', ...against(was[part].values, was[part].decode, part) });
				for (const k of seen.kept) if (k.edit === n && k.parts[part]) rows.push({ part, label: k.label, ...against(k.parts[part], was[part].decode * 32, part) });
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
				gpuMs: frames.map((f) => +(f.done - f.at).toFixed(1)),
				settledMs: now.sites.at - at.loaded,
			};
		}, [n, at]);
		const { rows, ...clocks } = row;
		out.steps.push({ name, ...row, live: (await live()).live });
		console.log(name, JSON.stringify({ ...clocks, gpuMs: clocks.gpuMs.slice(0, 12) }));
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
