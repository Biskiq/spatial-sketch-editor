// Glass that moves in the mounted exhibition: the caustic light that follows it at once, against the
// qualified photons that come later. In linear light, with the layer on and off, so that nothing but
// thrown light is compared.
//
//   OUT=<folder> [MOVE='{"id":"exhibit-glass-orb","by":[0.3,0,0]}'] [STEPS=60] [LOAD=…] [POSE=gallery] node live-caustic.mjs
//
// With STEPS the glass is dragged there, one step a picture.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ed = fileURLToPath(new URL('../../../..', import.meta.url)).replace(/\/$/, '');
const {
	OUT,
	POSE = 'gallery',
	LOAD = '{"lampShadows":true}',
	MOVE = '{"id":"exhibit-glass-orb","by":[0.3,0,0]}',
	STEPS = '1',
	LIMIT = '180',
} = process.env;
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
const out = { errors: [] };
try {
	const page = await browser.newPage({ viewport: { width: 1920, height: 600 } });
	page.on('console', (m) => m.type() === 'error' && out.errors.push(m.text().slice(0, 900)));
	page.on('pageerror', (e) => out.errors.push(String(e).slice(0, 900)));
	await page.goto(server.resolvedUrls.local[0] + 'tests/e2e/g4-stage-6b/mounted.html?backend=webgpu');
	await page.waitForFunction(() => window.g4Exhibition?.load, null, { timeout: 60000 });
	await page.evaluate(() => {
		const stage = () => window.__biskiqWorldQualification.stage;
		window.state = () => {
			const s = stage()?.snapshot?.();
			return { live: s?.skylight?.live ?? null, nav: s?.causticNavigation?.state ?? null, why: s?.causticNavigation?.reason ?? null, labels: s?.causticNavigation?.labels, caustic: s?.caustic ? { running: s.caustic.running, status: s.caustic.lastStatus, reason: s.caustic.lastReason ?? s.caustic.reason } : null, d1: !!s?.skylight?.bounce?.installed };
		};
		const capture = async () => {
			const seen = await window.__biskiqCanvasCapture('stage', { mode: 'linear', rgba: true, drawn: true });
			if (!seen?.ok) throw new Error(`capture: ${seen?.reason}`);
			return seen;
		};
		window.taken = {};
		/** Light that is thrown, alone: the picture with it, less the picture without. */
		window.take = async (name) => {
			const on = await capture();
			stage().setCausticNavigationPresentation(false);
			const off = await capture();
			// What thrown light sends on from where it lands, which is not in the rows below.
			stage().setCausticNavigationPresentation(false, true);
			const returned = await capture();
			stage().setCausticNavigationPresentation(true);
			const { width, height } = on;
			const less = (a, b) => Float32Array.from({ length: 3 * width * height }, (_, i) => {
				const at = 4 * Math.floor(i / 3) + (i % 3);
				return a.rgba[at] - b.rgba[at];
			});
			let whole = 0;
			for (let i = 0; i < width * height; i++) whole += off.rgba[4 * i + 1];
			window.taken[name] = { width, height, light: less(on, returned), whole, back: less(returned, off), off, all: Float32Array.from({ length: 3 * width * height }, (_, i) => on.rgba[4 * Math.floor(i / 3) + (i % 3)]) };
			return { width, height, whole };
		};
		/** Two pictures of thrown light, over squares of some size. */
		window.compare = (a, b, size, part = 'light') => {
			const [x, y] = [window.taken[a], window.taken[b]];
			const cells = ({ width, height, [part]: light }) => {
				const [w, h] = [Math.ceil(width / size), Math.ceil(height / size)];
				const sum = new Float64Array(w * h);
				for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) sum[Math.floor(j / size) * w + Math.floor(i / size)] += light[3 * (j * width + i) + 1];
				return sum;
			};
			const [p, q] = [cells(x), cells(y)];
			// Most squares, whatever the glass itself or the edge of a window does.
			const ratios = Array.from(p, (v, i) => v / q[i]).filter((v, i) => q[i] > 0.05 * (q.reduce((s, w) => s + w, 0) / q.length)).toSorted((s, t) => s - t);
			const at = (share) => +ratios[Math.floor(share * (ratios.length - 1))]?.toFixed(3);
			let [sp, sq, pp, qq, pq, apart] = [0, 0, 0, 0, 0, 0];
			for (let i = 0; i < p.length; i++) { sp += p[i]; sq += q[i]; pp += p[i] ** 2; qq += q[i] ** 2; pq += p[i] * q[i]; apart += Math.abs(p[i] - q[i]); }
			return { part, size, light: +(sp / sq).toFixed(4), alike: +(pq / Math.sqrt(pp * qq)).toFixed(4), apart: +(apart / sq).toFixed(4), ratio: [0.1, 0.5, 0.9].map(at) };
		};
		window.draw = (name, gain, part = 'light') => {
			const { width, height, [part]: light } = window.taken[name];
			const canvas = Object.assign(document.createElement('canvas'), { width, height });
			const context = canvas.getContext('2d');
			const image = context.createImageData(width, height);
			for (let i = 0; i < width * height; i++) {
				for (let c = 0; c < 3; c++) image.data[4 * i + c] = 255 * Math.min(1, Math.max(0, light[3 * i + c] * gain)) ** (1 / 2.2);
				image.data[4 * i + 3] = 255;
			}
			context.putImageData(image, 0, 0);
			return canvas.toDataURL('image/png').split(',')[1];
		};
		window.bright = (name) => {
			const { light } = window.taken[name];
			const g = Array.from({ length: light.length / 3 }, (_, i) => light[3 * i + 1]).toSorted((x, y) => x - y);
			return g[Math.floor(0.999 * g.length)];
		};
	});
	/** The picture after the one in which the settled light arrived. */
	const drawn = () => page.evaluate(async () => { for (let n = 0; n < 3; n++) await new Promise((done) => requestAnimationFrame(done)); });
	const until = async (what, test) => {
		const from = Date.now();
		for (;;) {
			const s = await page.evaluate(() => window.state());
			if (test(s)) return Date.now() - from;
			if (Date.now() - from > LIMIT * 1000) throw new Error(`${what}: ${JSON.stringify(s)}`);
			await page.waitForTimeout(20);
		}
	};
	const base = { ...JSON.parse(LOAD), preview: false };
	/** Since the last edit, or since the World was loaded. */
	const since = () => page.evaluate(() => Math.round(performance.now() - window.editedAt));
	await page.evaluate((options) => {
		window.editedAt = performance.now();
		window.g4Exhibition.setTurn('stage');
		return window.g4Exhibition.load({ revisionId: 'caustic-0', ...options });
	}, base);
	await page.evaluate((pose) => window.g4Exhibition.setNamedPose(pose), POSE);
	await until('live', (s) => s.live?.ready && s.live.thrown >= 48);
	await page.evaluate(() => window.take('live before'));
	await until('settled', (s) => s.nav === 'installed');
	out.coldSettledMs = await since();
	await drawn();
	await page.evaluate(() => window.take('settled before'));
	await page.evaluate(async ([base, { id, by }, steps]) => {
		for (let n = 1; n <= steps; n++) {
			await window.g4Exhibition.load({ ...base, revisionId: `caustic-${n}`, edit: true, moved: { id, by: by.map((v) => (v * n) / steps) } });
			// The clock runs from the last edit, not from when this script comes back to it.
			if (n < steps) await new Promise((done) => requestAnimationFrame(done));
			else window.editedAt = performance.now();
		}
	}, [base, JSON.parse(MOVE), +STEPS]);
	await until('first', (s) => s.nav !== 'installed' && s.live?.ready && s.live.thrown >= 1);
	out.firstMs = await since();
	await page.evaluate(() => window.take('first'));
	await until('whole', (s) => s.nav !== 'installed' && s.live?.ready && s.live.thrown >= 48);
	await page.evaluate(() => window.take('live'));
	await until('settled', (s) => s.nav === 'installed');
	out.settledMs = await since();
	await drawn();
	await page.evaluate(() => window.take('settled'));
	const gain = 1 / (await page.evaluate(() => window.bright('settled')));
	for (const name of ['live before', 'settled before', 'first', 'live', 'settled'])
		writeFileSync(`${OUT}/${name.replace(' ', '-')}.png`, Buffer.from(await page.evaluate(([n, g]) => window.draw(n, g), [name, gain]), 'base64'));
	out.rows = await page.evaluate(() => {
		const rows = [];
		// While it is followed, light that is sent on lies in the display bank with all other light.
		for (const [a, b] of [['live before', 'settled before'], ['first', 'settled'], ['live', 'settled']]) {
			const [x, y] = [window.taken[a], window.taken[b]];
			for (let i = 0; i < x.back.length; i++) {
				const at = 4 * Math.floor(i / 3) + (i % 3);
				x.back[i] = x.off.rgba[at] - y.off.rgba[at];
			}
			for (const size of [16, 48]) for (const part of ['back', 'all']) rows.push({ a, b, ...window.compare(a, b, size, part) });
		}
		for (const [a, b] of [['live before', 'settled before'], ['first', 'settled'], ['live', 'settled'], ['settled before', 'settled'], ['first', 'live']])
			for (const size of [4, 16, 48]) rows.push({ a, b, ...window.compare(a, b, size) });
		return rows;
	});
	for (const name of ['live before', 'settled before', 'first', 'live', 'settled'])
		writeFileSync(`${OUT}/${name.replace(' ', '-')}-back.png`, Buffer.from(await page.evaluate(([n, g]) => window.draw(n, g, 'back'), [name, 2 * gain]), 'base64'));
	for (const name of ['live before', 'settled before', 'first', 'live', 'settled'])
		writeFileSync(`${OUT}/${name.replace(' ', '-')}-all.png`, Buffer.from(await page.evaluate(([n, g]) => window.draw(n, g, 'all'), [name, gain]), 'base64'));
	const { rows, ...clocks } = out;
	clocks.whole = await page.evaluate(() => Object.fromEntries(Object.entries(window.taken).map(([k, { light, whole }]) => { let sum = 0; for (let i = 1; i < light.length; i += 3) sum += light[i]; return [k, [Math.round(sum), Math.round(whole)]]; })));
	console.log(JSON.stringify(clocks));
	for (const row of rows) console.log(JSON.stringify(row));
} finally {
	writeFileSync(`${OUT}/live-caustic.json`, JSON.stringify(out, null, 1));
	if (out.errors.length) console.log('errors', out.errors.length, [...new Set(out.errors)].slice(0, 6));
	await browser.close();
	await server.close();
}
