/**
 * E2 mounted Hall: receiver-relative exterior reflections on the production
 * World components, independent of the camera, and Save → reopened World
 * pixels with a wet porous receiver, compared only once reflections and D1
 * (with its installed fog and rain product) have settled on both sides.
 * Run from apps/editor: node tests/e2e/e2-observatory/mounted.mjs [out]
 */
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { decodePng } from '../d8c-probe/requal/png.mjs';

const out = process.argv[2];
if (out) await mkdir(out, { recursive: true });
const server = await createServer({
	configFile: resolve('tests/e2e/e2-observatory/vite.config.ts'),
	server: { host: '127.0.0.1', port: 5388 },
	logLevel: 'error',
});
const failures = [];
const report = {};
let browser;
const frames = (page) =>
	page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
function difference(a, b) {
	const x = decodePng(a),
		y = decodePng(b);
	let max = 0,
		sum = 0;
	for (let i = 0; i < x.data.length; i++) {
		if (i % 4 === 3) continue;
		const d = Math.abs(x.data[i] - y.data[i]);
		max = Math.max(max, d);
		sum += d;
	}
	return { max, mean: sum / ((x.data.length * 3) / 4) };
}
try {
	await server.listen();
	browser = await chromium.launch({
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
	for (const backend of ['webgpu', 'webgl2']) {
		const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
		const errors = [];
		page.on('pageerror', (e) => (console.error(String(e).slice(0, 800)), errors.push(String(e))));
		page.on('console', (m) => m.type() === 'error' && (console.error(m.text().slice(0, 800)), errors.push(m.text())));
		const expect = (ok, message) => ok || failures.push(`${backend}: ${message}`);
		await page.goto(`${server.resolvedUrls.local[0]}tests/e2e/e2-observatory/mounted.html?backend=${backend}`);
		await page.waitForFunction(() => typeof window.e2ReadHall === 'function', null, { timeout: 60_000 });
		// Settled: every receiver field built, and D1 showing its fine level (not
		// an unconverged provisional display) with the weather product installed.
		// A D1 failure ends the wait at once and is reported.
		const reflected = (s) => s.stats.cells.length && s.stats.ready === s.stats.cells.length && !s.stats.running;
		const diffused = (s) => s.bounce?.installed && !s.bounce.provisional && s.bounce.fine > 0 && s.bounce.weather;
		const settle = async () => {
			const deadline = Date.now() + 180_000;
			let state;
			do {
				state = await page.evaluate(() => window.e2ReadHall());
				if ((reflected(state) && diffused(state)) || state.bounce?.failed) return state;
				await new Promise((r) => setTimeout(r, 500));
			} while (Date.now() < deadline);
			return state;
		};
		const settled = (s, when) => {
			expect(reflected(s), `${when}: reflections unsettled`);
			expect(diffused(s), `${when}: D1 unsettled ${JSON.stringify(s.bounce)?.slice(0, 300)}`);
			expect(s.bounce?.failed === null, `${when}: D1 failed ${s.bounce?.failed}`);
			expect(s.bounce?.weather?.fog === 1, `${when}: fog occurrences ${s.bounce?.weather?.fog}`);
			expect(s.bounce?.weather?.rain > 0, `${when}: rain ${s.bounce?.weather?.rain}`);
			expect(s.wet.includes('SceneEntityBody:wet-plinth'), `${when}: wet receiver ${s.wet}`);
		};
		const first = await settle();
		settled(first, 'opened');
		expect(first.backend === backend, `backend ${first.backend}`);
		const exterior = first.receivers.filter((r) => first.stats.cells.some((c) => c.join() === r.cell.join()));
		const textures = new Set(exterior.map((r) => r.texture));
		// Receivers in different footprints sample their own cell's prefiltered field.
		const byCell = new Map();
		for (const r of exterior) byCell.set(r.cell.join(), [...(byCell.get(r.cell.join()) ?? []), r.texture]);
		expect(first.stats.cells.length >= 3, `resident cells ${first.stats.cells.length}`);
		expect(textures.size >= 3, `distinct exterior fields ${textures.size}`);
		expect([...byCell.values()].every((t) => new Set(t).size === 1), 'one field per cell');
		expect(first.stats.coalesced === 0, `coalesced ${first.stats.coalesced}`);
		const before = await page.screenshot();
		// Move the camera across the Hall: bindings and cells must not follow it.
		const moved = await page.evaluate(() => window.e2MoveCamera([100, 6, 60], [36, 3, 20]));
		const key = (s) => JSON.stringify(s.receivers.map((r) => [r.centre, r.texture]));
		expect(key(moved) === key(first), 'camera move rebinds receivers');
		expect(JSON.stringify(moved.stats.cells) === JSON.stringify(first.stats.cells), 'camera move changes cells');
		expect(moved.stats.ready === first.stats.ready, 'camera move rebuilds fields');
		await page.evaluate(() => window.e2MoveCamera([-30, 12, -24], [36, 3, 20]));
		await frames(page);
		const returned = await page.screenshot();
		const save = await page.evaluate(() => window.e2Reopen());
		expect(save.identical, 'Save text did not reproduce');
		await page.waitForFunction(() => typeof window.e2ReadHall === 'function');
		const reopened = await settle();
		settled(reopened, 'reopened');
		const level = (s) => JSON.stringify([s.bounce.weather, s.bounce.d1?.level, s.bounce.d1?.quality, s.bounce.d1?.labels]);
		expect(level(reopened) === level(first), `reopened D1 level ${level(reopened)} vs ${level(first)}`);
		await frames(page);
		const after = await page.screenshot();
		expect(JSON.stringify(reopened.stats.cells) === JSON.stringify(first.stats.cells), 'reopened cells differ');
		const reopen = difference(before, after),
			camera = difference(before, returned);
		expect(reopen.max <= 2, `reopened pixels differ by ${reopen.max}/255`);
		expect(errors.length === 0, `page errors ${errors.slice(0, 3).join(' | ')}`);
		report[backend] = {
			cells: first.stats.cells,
			exteriorReceivers: exterior.length,
			distinctFields: textures.size,
			stats: first.stats,
			diffuse: {
				opened: { ...first.bounce, d1: first.bounce?.d1 && { ...first.bounce.d1, memory: undefined } },
				reopened: { weather: reopened.bounce?.weather, fine: reopened.bounce?.fine, settledMs: reopened.bounce?.settledMs },
			},
			wet: first.wet,
			movedStats: moved.stats,
			reopen,
			cameraReturn: camera,
			save,
		};
		if (out) {
			await writeFile(join(out, `${backend}-before.png`), before);
			await writeFile(join(out, `${backend}-reopened.png`), after);
		}
		await page.close();
	}
} finally {
	await browser?.close();
	await server.close();
}
console.log(JSON.stringify({ report, failures }, null, 1));
if (out) await writeFile(join(out, 'mounted.json'), JSON.stringify({ report, failures }, null, 1));
if (failures.length) process.exitCode = 1;
