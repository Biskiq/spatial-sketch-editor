// What a person sees while something in the mounted exhibition moves: a film of the Stage, how long
// each picture took, and whether light went missing on the way.
//
//   OUT=<folder> [SCENES=orb,camera,lamp,screen] [LOAD=…] [SECONDS=4] [FILM=0] node live-record.mjs
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ed = fileURLToPath(new URL('../../../..', import.meta.url)).replace(/\/$/, '');
const {
	OUT,
	SCENES = 'orb,camera,lamp,screen',
	LOAD = '{"lampShadows":true}',
	SECONDS = '4',
	FILM = '1',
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
/** What moves, and how far it swings from where it stands. */
const MOVES = {
	orb: { id: 'exhibit-glass-orb', by: [0.35, 0, 0] },
	lamp: { id: 'gallery-light-centre', by: [1, 0, 0.6] },
	screen: { id: 'gallery-screen', by: [0, 0, -1.2] },
};
const out = { scenes: [], errors: [] };
try {
	const page = await browser.newPage({ viewport: { width: 1920, height: 600 } });
	page.on('console', (m) => m.type() === 'error' && out.errors.push(m.text().slice(0, 900)));
	page.on('pageerror', (e) => out.errors.push(String(e).slice(0, 900)));
	await page.goto(server.resolvedUrls.local[0] + 'tests/e2e/g4-stage-6b/mounted.html?backend=webgpu');
	await page.waitForFunction(() => window.g4Exhibition?.load, null, { timeout: 60000 });
	await page.evaluate(() => {
		window.state = () => {
			const s = window.__biskiqWorldQualification?.stage?.snapshot?.();
			return { live: s?.skylight?.live ?? null, settled: s?.causticNavigation?.state === 'installed' };
		};
	});
	const until = async (what, test) => {
		const from = Date.now();
		for (;;) {
			const s = await page.evaluate(() => window.state());
			if (test(s)) return Date.now() - from;
			if (Date.now() - from > LIMIT * 1000) throw new Error(`${what}: ${JSON.stringify(s)}`);
			await page.waitForTimeout(50);
		}
	};
	const base = { ...JSON.parse(LOAD), preview: false };
	await page.evaluate(async (options) => {
		window.g4Exhibition.setTurn('stage');
		await window.g4Exhibition.load({ revisionId: 'film', ...options });
		window.g4Exhibition.setNamedPose('gallery');
	}, base);
	// As `EXHIBITION_POSES.gallery`.
	const pose = { eye: [7.9, 1.65, 7.8], target: [6.2, 1, 4.35], fov: 58 };
	for (const [n, name] of SCENES.split(',').entries()) {
		await until('settled', (s) => s.settled && s.live?.ready && s.live.thrown >= 16);
		const seen = await page.evaluate(
			async ([base, moved, pose, seconds, film, n]) => {
				const canvas = [...document.querySelectorAll('canvas')].toSorted((a, b) => b.width * b.height - a.width * a.height)[0];
				const parts = [];
				let recorder = null;
				if (film) {
					recorder = new MediaRecorder(canvas.captureStream(60), { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 16e6 });
					recorder.ondataavailable = (e) => parts.push(e.data);
					recorder.start();
				}
				const [gaps, edits, thrown, trace] = [[], [], [], []];
				let [unlit, dark, still, wasLit] = [0, 0, 0, true];
				const from = performance.now();
				let last = from;
				for (;;) {
					const t = (performance.now() - from) / 1000;
					if (t > seconds + 2) break;
					// It swings out and back, then rests where it began.
					const at = Math.min(t, seconds);
					const swing = Math.sin((Math.PI * 2 * at) / seconds);
					const started = performance.now();
					if (t < seconds) {
						if (moved) await window.g4Exhibition.load({ ...base, revisionId: `film-${n}-${gaps.length}`, edit: true, moved: { id: moved.id, by: moved.by.map((v) => v * swing) } });
						else window.g4Exhibition.setPose({ ...pose, eye: [pose.eye[0] + 0.8 * swing, pose.eye[1], pose.eye[2] + 0.4 * swing] });
						edits.push(performance.now() - started);
					} else still++;
					await new Promise((done) => requestAnimationFrame(done));
					const s = window.state();
					// Neither settled light nor any found for this view. An edit that is yet to be drawn counts
					// too: `dark` has every such picture, `unlit` those that come in a row.
					const lit = s.settled || (s.live?.ready && s.live.thrown > 0);
					if (!lit) dark++;
					if (!lit && !(s.live?.ready && wasLit)) unlit++;
					wasLit = lit;
					thrown.push(s.live?.thrown ?? 0);
					gaps.push(performance.now() - last);
					last = performance.now();
					trace.push([+(t * 1000).toFixed(0), +gaps.at(-1).toFixed(1), +(edits[gaps.length - 1] ?? 0).toFixed(1), s.settled, s.live?.ready ?? false, s.live?.thrown ?? 0, s.live?.refused ?? null]);
				}
				const moving = gaps.slice(1, gaps.length - still);
				const say = (values) => {
					const v = values.toSorted((a, b) => a - b);
					const at = (share) => +v[Math.floor(share * (v.length - 1))]?.toFixed(1);
					return { n: v.length, p50: at(0.5), p95: at(0.95), worst: at(1) };
				};
				let data = null;
				if (recorder) {
					await new Promise((done) => { recorder.onstop = done; recorder.stop(); });
					data = await new Promise((done) => {
						const reader = new FileReader();
						reader.onload = () => done(reader.result.split(',')[1]);
						reader.readAsDataURL(new Blob(parts));
					});
				}
				return { moving: say(moving), edit: say(edits), unlit, dark, thrown: say(thrown.slice(0, moving.length)), size: [canvas.width, canvas.height], trace, data };
			},
			[base, MOVES[name] ?? null, pose, +SECONDS, FILM !== '0', n],
		);
		const { data, trace, ...figures } = seen;
		if (data) writeFileSync(`${OUT}/${name}.webm`, Buffer.from(data, 'base64'));
		console.log(name, JSON.stringify(figures));
		out.scenes.push({ name, ...figures, trace });
	}
} finally {
	writeFileSync(`${OUT}/live-record.json`, JSON.stringify(out, null, 1));
	if (out.errors.length) console.log('errors', out.errors.length, [...new Set(out.errors)].slice(0, 6));
	await browser.close();
	await server.close();
}
