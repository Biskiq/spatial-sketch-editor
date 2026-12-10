// LF ground qualification: final-canvas witnesses for the ground repair.
//   npx vite --config tests/e2e/lf4-qualification/vite.config.ts --port 5355 --strictPort
//   node tests/e2e/lf-ground-qualification/run.mjs /tmp/lf-ground
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const port = process.env.LFG_PORT ?? '5355';
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the qualification evidence');
await mkdir(output, { recursive: true });

const utc = (hour, minute) => Math.floor(Date.UTC(2025, 2, 20, hour, minute) / 1000);
const INSTANTS = { noon: utc(16, 20), golden: utc(22, 30), civilDusk: utc(23, 40) };
// World points on the final canvas (exterior pose).
const POINTS = {
	open: [5.5, 0, 12], openWest: [-5, 0, 9], openEast: [16, 0, 9],
	court1: [5.5, 0, 1], court2: [5.5, 0, 2.5], courtEdge: [5.5, 0, 3.9],
	outside1: [5.5, 0, 4.4], outside2: [5.5, 0, 5.5], outside3: [5.5, 0, 7.5],
	roof: [2, 3.1, 2],
};
const INTERIOR = { floor: [1.2, 0.1, 2.8], wall: [0.1, 1.4, 2.6] };
const srgb = (x) => {
	const v = Math.max(0, Math.min(1, x));
	return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
};
const luma = (rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
const failures = [];
const reports = {};
try {
	for (const backend of ['webgpu', 'webgl2']) {
		for (const response of ['calibrated', 'spatial']) {
			const tag = `${backend}-${response}`;
			const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
			const errors = [];
			page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
			page.on('pageerror', (error) => errors.push(String(error)));
			if (backend === 'webgl2') await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
			await page.goto(`http://localhost:${port}/tests/e2e/lf-ground-qualification/index.html?response=${response}`);
			await page.waitForFunction(() => window.lfg !== undefined, null, { timeout: 60_000 });
			assert.equal(await page.evaluate(() => window.lfg.backend), backend);
			const expect = (ok, message) => { if (!ok) failures.push(`${tag}: ${message}`); };
			// Settled on a product newer than `after` (an LF5 installed key), when given.
			const settled = (after) => page.waitForFunction((previous) => {
				const s = window.lfg.state();
				const k = window.lfg.stats();
				if (s.kind !== 'geographic') return !s.pending && s.kind !== null;
				return !s.pending && s.quality === 'full' && (k?.failed || (!k?.work && k?.installed?.level === 'settled' && k.installed.key !== previous));
			}, after ?? null, { timeout: 120_000 }).then(() => page.evaluate(() => window.lfg.redraw()));
			const shoot = async (name, points) => {
				const at = await page.evaluate((p) => window.lfg.project(Object.values(p)), points);
				const buffer = await page.screenshot({ path: join(output, `${tag}-${name}.png`) });
				const image = sharp(buffer);
				const { width } = await image.metadata();
				const raw = await image.removeAlpha().raw().toBuffer();
				const read = {};
				Object.keys(points).forEach((key, index) => {
					const { x, y } = at[index];
					const acc = [0, 0, 0]; let n = 0;
					for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
						const i = ((Math.round(y) + dy) * width + Math.round(x) + dx) * 3;
						acc[0] += raw[i]; acc[1] += raw[i + 1]; acc[2] += raw[i + 2]; n++;
					}
					read[key] = acc.map((v) => Math.round(v / n));
				});
				return read;
			};
			const report = { backend, response, instants: {}, errors };
			await settled();
			for (const [name, instant] of Object.entries(INSTANTS)) {
				const previous = await page.evaluate(() => window.lfg.stats()?.installed?.key);
				const changed = (await page.evaluate(() => window.lfg.state().sunAltitude)) !== null;
				await page.evaluate((t) => window.lfg.setTime(t), instant);
				await settled(changed && name !== 'noon' ? previous : undefined);
				const state = await page.evaluate(() => window.lfg.state());
				const canvas = await shoot(name, POINTS);
				const snapshot = await page.evaluate((p) => window.lfg.snapshot(Object.values(p)), POINTS);
				await page.evaluate(() => window.lfg.redraw());
				const expected = state.ground.map((value) => srgb(value * state.gain));
				report.instants[name] = { state, canvas, snapshot, expected };
				expect(Math.abs(state.exposure - state.gain) <= 1e-9 * Math.max(1, state.gain) || state.gain === 1, `${name}: presenter exposure is the look gain`);
				for (const key of ['open', 'openWest', 'openEast']) {
					expect(canvas[key].every((v, c) => Math.abs(v - expected[c]) <= 4), `${name}: ${key} ${canvas[key]} ≈ graded ground ${expected}`);
				}
				expect(luma(canvas.open) >= 20, `${name}: open ground is visible (${canvas.open})`);
				// Inside the lattice the ground reads LF5 sky (never more than open sky) plus, on
				// WebGPU, LF6's one bounce off the adjacent white walls: at most 10 % above open
				// ground here. No second open-sky term may stack on top (that would be ~2×).
				const allowance = backend === 'webgpu' ? 1.1 : 1;
				for (const key of ['court1', 'court2', 'courtEdge']) {
					expect(luma(canvas[key]) > 0 && luma(canvas[key]) <= luma(canvas.open) * allowance + 3, `${name}: courtyard ${key} ${canvas[key]} lit, within open ground plus bounce`);
				}
				expect(snapshot !== null && snapshot.encoding === 'srgb8' || state.gain === 1, `${name}: graded snapshot`);
				Object.keys(POINTS).forEach((key, index) => {
					const s = snapshot?.pixels[index];
					if (s === null) return; // outside the snapshot's 16:10 frame
					expect(s && s.every((v, c) => Math.abs(v - canvas[key][c]) <= 6), `${name}: snapshot ${key} ${s} ≈ canvas ${canvas[key]}`);
				});
			}
			const dusk = report.instants.civilDusk.state.sunAltitude;
			expect(dusk < 0 && dusk > -6, `civil dusk Sun altitude ${dusk}`);

			// Enclosed receiver at civil dusk (no direct Sun): sealed Rooms stay dark.
			await page.evaluate(() => { window.lfg.pose('interior'); return window.lfg.redraw(); });
			const interior = await shoot('civilDusk-interior', INTERIOR);
			report.interior = interior;
			for (const key of Object.keys(INTERIOR)) {
				expect(luma(interior[key]) <= Math.max(3, 0.02 * luma(report.instants.civilDusk.canvas.open)), `sealed ${key} ${interior[key]} stays dark`);
			}
			await page.evaluate(() => { window.lfg.pose('exterior'); return window.lfg.redraw(); });

			// Exposure-only edits: no optical or visibility work, graded ground follows.
			const before = await page.evaluate(() => ({ producer: window.lfg.producer(), stats: window.lfg.stats() }));
			await page.evaluate(() => window.lfg.setHold(-12));
			await page.evaluate(() => window.lfg.redraw());
			const held = await page.evaluate(() => window.lfg.state());
			const heldCanvas = await shoot('civilDusk-held', { open: POINTS.open });
			const after = await page.evaluate(() => ({ producer: window.lfg.producer(), stats: window.lfg.stats() }));
			report.held = { state: held, canvas: heldCanvas, before, after };
			expect(after.producer.fullBuilds === before.producer.fullBuilds && after.producer.coarseBuilds === before.producer.coarseBuilds, 'exposure-only: zero optical builds');
			expect(after.stats.faces === before.stats.faces && after.stats.publications === before.stats.publications, 'exposure-only: zero skylight work');
			expect(held.gain === 2 ** -12 && Math.abs(held.exposure - held.gain) < 1e-12, 'held gain reaches the presenter');
			await page.evaluate(() => window.lfg.setHold(null));

			// A geographic edit during pending evaluation keeps one coherent frame.
			const duskKey = await page.evaluate(() => window.lfg.stats()?.installed?.key);
			await page.evaluate((t) => window.lfg.setTime(t), INSTANTS.noon);
			await settled(duskKey);
			const steady = await page.evaluate(() => window.lfg.state());
			const steadyCanvas = await shoot('pending-before', POINTS);
			await page.evaluate((t) => window.lfg.setTime(t), INSTANTS.golden + 600);
			const during = await page.evaluate(async () => { await window.lfg.redraw(); return window.lfg.state(); });
			const pendingCanvas = await shoot('pending-during', POINTS);
			const stillPending = await page.evaluate(() => window.lfg.state().pending);
			await settled(await page.evaluate(() => window.lfg.stats()?.installed?.key));
			const next = await page.evaluate(() => window.lfg.state());
			const nextCanvas = await shoot('pending-after', POINTS);
			report.pending = { steady, during, stillPending, steadyCanvas, pendingCanvas, next, nextCanvas };
			expect(during.pending, 'the edit is observed while evaluation is pending');
			expect(during.opticalKey === steady.opticalKey && during.gain === steady.gain && during.exposure === steady.exposure, 'pending keeps the accepted product and its gain together');
			if (stillPending) {
				for (const key of Object.keys(POINTS)) {
					expect(pendingCanvas[key].every((v, c) => Math.abs(v - steadyCanvas[key][c]) <= 2), `pending frame ${key} ${pendingCanvas[key]} = accepted ${steadyCanvas[key]}`);
				}
			}
			expect(next.opticalKey !== steady.opticalKey && Math.abs(next.exposure - next.gain) <= 1e-9 * next.gain, 'the next product lands with its own gain');

			// Stylized control.
			await page.evaluate(() => window.lfg.stylized());
			await settled();
			report.stylized = { state: await page.evaluate(() => window.lfg.state()), canvas: await shoot('stylized', POINTS) };
			expect(report.stylized.state.exposure === 1 || response === 'spatial', 'stylized presents at unit gain');

			expect(!errors.length, `no browser or GPU errors (${errors.slice(0, 2).join(' | ')})`);
			report.failures = failures.filter((message) => message.startsWith(tag));
			reports[tag] = report;
			await writeFile(join(output, `${tag}.json`), JSON.stringify(report, null, 2));
			const brief = Object.fromEntries(Object.entries(report.instants).map(([k, v]) => [k, { alt: v.state.sunAltitude?.toFixed(1), gain: v.state.gain.toExponential(2), expected: v.expected, open: v.canvas.open, court: v.canvas.court2, edge: v.canvas.courtEdge, out: v.canvas.outside1, snapOpen: v.snapshot?.pixels[0] }]));
			console.log(tag, JSON.stringify({ brief, interior: report.interior, stylized: report.stylized.canvas.open, failures: report.failures }));
			await page.close();
		}
	}
} finally {
	await browser.close();
}
await writeFile(join(output, 'summary.json'), JSON.stringify({ failures }, null, 2));
assert.deepEqual(failures, []);
