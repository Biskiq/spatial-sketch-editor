/**
 * LF2 browser witness. Drives `Harness.svelte` (real CanvasHost, presenter and
 * product renderer) on the observed WebGPU backend and on forced WebGL2, compares
 * canvas pixels with `reference.mjs`, and writes an evidence JSON plus PNGs.
 *
 *   npx vite --config vite.lf2-reproduction.config.ts       # in apps/editor
 *   node tests/e2e/lf2-reproduction/run.mjs <out-dir> [webgpu|webgl2]
 */
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { litRun } from './lit-run.mjs';
import { accountingRun } from './accounting-run.mjs';
import { calibrated8, deltaE00, shoulder, spatial8, toSrgb8 } from './reference.mjs';

const port = process.env.LF2_PORT ?? '5341';
const out = process.argv[2];
if (!out) throw new Error('Provide an output directory');
const only = process.argv[3];
await mkdir(out, { recursive: true });
const base = `http://127.0.0.1:${port}/tests/e2e/lf2-reproduction/index.html`;

const results = [];
function check(backend, name, ok, detail) {
	results.push({ backend, name, ok, detail });
	console.log(`${ok ? 'PASS' : 'FAIL'} [${backend}] ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
}

async function open(browser, backend, params, errors, view = { width: 960, height: 600, dpr: 1 }) {
	const page = await browser.newPage({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.dpr });
	if (backend === 'webgl2') {
		await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }));
	}
	page.on('pageerror', (e) => errors.push(String(e)));
	page.on('console', (m) => {
		// The recovery step's own, deliberate loss notification is not a page error.
		if (m.type() === 'error' && !/lf2 witness|Device Lost/.test(m.text())) errors.push(m.text());
	});
	await page.goto(`${base}?${new URLSearchParams(params)}`);
	await page.waitForFunction(() => window.lf2Ready === true && window.lf2ContentReady === true, null, { timeout: 30_000 });
	await settle(page);
	return page;
}

async function settle(page) {
	await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
	await sleep(250);
}

/** Decode a PNG screenshot to RGBA in the page; returns a flat array. */
async function frame(page, name) {
	const png = await page.screenshot({ clip: { x: 0, y: 0, width: 960, height: 600 } });
	if (name) await writeFile(join(out, `${name}.png`), png);
	const b64 = png.toString('base64');
	return page.evaluate(async (data) => {
		const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
		const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
		const ctx = canvas.getContext('2d');
		ctx.drawImage(bitmap, 0, 0);
		return { width: bitmap.width, height: bitmap.height, data: [...ctx.getImageData(0, 0, bitmap.width, bitmap.height).data] };
	}, b64);
}

const px = (f, x, y) => {
	const i = (y * f.width + x) * 4;
	return [f.data[i], f.data[i + 1], f.data[i + 2], f.data[i + 3]];
};
const mean = (f, r) => {
	const sum = [0, 0, 0];
	let n = 0;
	let clipped = 0;
	for (let y = r.y; y < r.y + r.h; y += 1) {
		for (let x = r.x; x < r.x + r.w; x += 1) {
			const p = px(f, x, y);
			for (let c = 0; c < 3; c += 1) sum[c] += p[c];
			if (p[0] === 255 && p[1] === 255 && p[2] === 255) clipped += 1;
			n += 1;
		}
	}
	return { rgb: sum.map((v) => Math.round(v / n)), clipped: clipped / n };
};
const maxDiff = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

function regionDiff(a, b, r) {
	let max = 0;
	let count = 0;
	for (let y = r.y; y < r.y + r.h; y += 1) {
		for (let x = r.x; x < r.x + r.w; x += 1) {
			const d = maxDiff(px(a, x, y), px(b, x, y));
			if (d > 1) count += 1;
			max = Math.max(max, d);
		}
	}
	return { max, over1: count, pixels: r.w * r.h };
}

const grey = (v) => [v, v, v];

async function chartChecks(backend, label, page, ev, content) {
	const f = await frame(page, `${backend}-${label}`);
	const response = ev === null ? (rgb) => calibrated8(rgb) : (rgb) => spatial8(rgb, ev);
	const hot = content.hot.map((_, i) => mean(f, content.regions.hot[i]));
	const expectedHot = content.hot.map((v) => response(grey(v)));
	if (ev === 0) {
		const want = [128, 240, 250, 253, 254];
		check(backend, `${label}: five hot quads read [128,240,250,253,254] ±1`, hot.every((h, i) => Math.abs(h.rgb[0] - want[i]) <= 1 && maxDiff(h.rgb, grey(h.rgb[0])) <= 1), hot.map((h) => h.rgb[0]));
	}
	check(backend, `${label}: hot quads within ΔE00 2 of the independent reference`, hot.every((h, i) => deltaE00(h.rgb, expectedHot[i]) <= 2), hot.map((h, i) => +deltaE00(h.rgb, expectedHot[i]).toFixed(3)));
	const patches = content.patch.map((_, i) => mean(f, content.regions.patch[i]));
	const dE = patches.map((p, i) => deltaE00(p.rgb, response(grey(content.patch[i]))));
	check(backend, `${label}: neutral chart ΔE00 ≤ 2 (max ${Math.max(...dE).toFixed(3)})`, Math.max(...dE) <= 2, dE.map((d) => +d.toFixed(3)));
	// Spatial at or below +0: the highlight patches must keep their differentiation. A deliberate +1 stop or the Calibrated baseline saturates the 8x patch by definition, so those frames only record it.
	const clipRule = ev !== null && ev <= 0;
	check(backend, `${label}: ${clipRule ? 'no patch clipped in more than 1% of pixels' : 'clipped fractions recorded'}`, !clipRule || patches.every((p) => p.clipped <= 0.01), patches.map((p) => +p.clipped.toFixed(3)));
	const ramp = patches.map((p) => p.rgb[0]);
	check(backend, `${label}: chart ramp is monotone`, ramp.every((v, i) => i === 0 || v >= ramp[i - 1]), ramp);
	const alpha = px(f, 480, 130)[3];
	check(backend, `${label}: opaque output`, alpha === 255, alpha);
	return { frame: f, hot, patches };
}

async function backendRun(browser, backend) {
	const errors = [];
	const evidence = { backend, requested: backend };
	if (process.env.LF2_ACCOUNTING_ONLY === '1') {
		await accountingRun({ backend, check, open, settle, errors, browser, evidence });
		check(backend, 'no page or console errors', errors.length === 0, errors.slice(0, 5));
		return evidence;
	}
	if (process.env.LF2_LIT_ONLY === '1') {
		await litRun({ backend, check, open, frame, mean, px, errors, browser, evidence });
		check(backend, 'no page or console errors', errors.length === 0, errors.slice(0, 5));
		return evidence;
	}

	// A. Stage-style mixed frame (editor ink bound), exposure 0.
	let page = await open(browser, backend, { scene: 'chart', ev: '0', ink: '1' }, errors);
	const content = await page.evaluate(() => window.lf2.content);
	let stats = await page.evaluate(() => window.lf2.stats());
	check(backend, 'observed backend matches the request', stats.backend === backend, stats.backend);
	check(backend, 'chart took the mixed path', stats.presenter?.path === 'spatial-mixed', stats.presenter?.path);
	evidence.mixed = stats.presenter;
	const mixed = await chartChecks(backend, 'stage-mixed', page, 0, content);

	// Exposure edit: exactly one more frame, no recapture; idle: none.
	const idleBefore = await page.evaluate(() => window.lf2.stats());
	await sleep(1000);
	const idleAfter = await page.evaluate(() => window.lf2.stats());
	check(backend, 'no idle frames after settle', idleAfter.presenter.mixedFrames === idleBefore.presenter.mixedFrames, [idleBefore.presenter.mixedFrames, idleAfter.presenter.mixedFrames]);
	await page.evaluate(() => window.lf2.setResponse({ kind: 'spatial-v1', exposureEV: 1 }));
	await settle(page);
	const edited = await page.evaluate(() => window.lf2.stats());
	check(backend, 'an exposure edit draws exactly one frame', edited.presenter.mixedFrames - idleAfter.presenter.mixedFrames === 1, edited.presenter.mixedFrames - idleAfter.presenter.mixedFrames);
	await chartChecks(backend, 'stage-mixed-ev+1', page, 1, content);
	await page.evaluate(() => window.lf2.setResponse({ kind: 'spatial-v1', exposureEV: -1 }));
	await settle(page);
	await chartChecks(backend, 'stage-mixed-ev-1', page, -1, content);
	await page.evaluate(() => window.lf2.setResponse({ kind: 'spatial-v1', exposureEV: 0 }));
	await settle(page);

	// Snapshot through the real function (half-float target, shoulder on readback).
	const snap = await page.evaluate(() => window.lf2.snapshot(0));
	if (snap === null) check(backend, 'snapshot rendered', false);
	else {
		check(backend, 'snapshot is display-encoded', snap.encoding === 'srgb8', snap.encoding);
		const scale = snap.width / 960;
		const sx = (r) => ({ x: Math.round((r.x + r.w / 2) * scale), y: Math.round((r.y + r.h / 2) * scale) });
		const at = (r) => {
			const { x, y } = sx(r);
			const i = (y * snap.width + x) * 4;
			return [snap.pixels[i], snap.pixels[i + 1], snap.pixels[i + 2]];
		};
		const dE = content.patch.map((_, i) => deltaE00(at(content.regions.patch[i]), mixed.patches[i].rgb));
		const dh = content.hot.map((_, i) => deltaE00(at(content.regions.hot[i]), mixed.hot[i].rgb));
		check(backend, `snapshot matches the Stage (patches max ΔE00 ${Math.max(...dE).toFixed(3)}, hot max ${Math.max(...dh).toFixed(3)})`, Math.max(...dE, ...dh) <= 2, { patches: dE.map((d) => +d.toFixed(3)), hot: dh.map((d) => +d.toFixed(3)) });
		evidence.snapshot = { width: snap.width, height: snap.height };
	}

	// Snapshot qualification: state restoration, lifecycle and cost of the output-target mechanism.
	{
		const liveBefore = await frame(page, null);
		const audit = await page.evaluate(() => window.lf2.snapshotAudit(20));
		await settle(page);
		const liveAfter = await frame(page, null);
		evidence.snapshotAudit = audit;
		check(backend, 'snapshot restores every renderer field it touches (tone mapping, exposure, targets, viewport, scissor, clear, autoClear)', audit.rows.every((r) => r.restored), audit.rows.map((r) => ({ ev: r.ev, restored: r.restored })));
		check(backend, 'snapshot leaves the renderer restored even before its target is disposed', audit.rows.every((r) => r.restoredBeforeDispose));
		check(backend, 'spatial snapshots are display-encoded and Calibrated stays linear8 for the host encoder', audit.rows[0].encoding === 'srgb8' && audit.rows[1].encoding === 'srgb8' && audit.rows[2].encoding === 'linear8', audit.rows.map((r) => r.encoding));
		check(backend, `${audit.runs} repeated snapshots leave the texture ledger flat`, audit.textures[0] === audit.textures[1], audit.textures);
		check(backend, 'the live Stage frame is unchanged by snapshots', regionDiff(liveBefore, liveAfter, { x: 0, y: 0, w: 960, h: 600 }).max <= 0, regionDiff(liveBefore, liveAfter, { x: 0, y: 0, w: 960, h: 600 }));
		check(backend, `snapshot cost is bounded (median ${audit.medianMs.toFixed(1)} ms, p95 ${audit.p95Ms.toFixed(1)} ms, ${audit.rows[0].bytes} B target)`, audit.medianMs < 250, { medianMs: audit.medianMs, p95Ms: audit.p95Ms, maxMs: audit.maxMs });
	}

	// Device loss: a new generation recovers and still reads correctly.
	const genBefore = (await page.evaluate(() => window.lf2.stats())).generation;
	const lost = await page.evaluate(() => window.lf2.loseDevice());
	if (lost === 'webgl2') {
		// By design a WebGL2 loss is not looped: the surface presents Retry, and Retry is a fresh attempt.
		const retry = page.getByRole('button', { name: 'Retry' });
		await retry.waitFor({ timeout: 15_000 }).catch(() => undefined);
		check(backend, 'webgl2 loss presents Retry (designed behaviour)', (await retry.count()) === 1);
		await retry.click().catch(() => undefined);
	}
	await page.waitForFunction((g) => window.lf2.stats().generation > g && window.lf2Ready === true, genBefore, { timeout: 30_000 }).catch(() => undefined);
	await settle(page);
	const after = await page.evaluate(() => window.lf2.stats());
	check(backend, `renderer-generation recovery after ${lost} loss`, after.generation > genBefore, { before: genBefore, after: after.generation, backend: after.backend });
	if (after.generation > genBefore) {
		await chartChecks(backend, 'after-recovery', page, 0, content);
		evidence.recovered = after.presenter;
	}
	await page.close();

	// B. Plain World frame (no ink bound): Three's built-in output path.
	page = await open(browser, backend, { scene: 'chart', ev: '0', ink: '0' }, errors);
	stats = await page.evaluate(() => window.lf2.stats());
	check(backend, 'plain chart took the built-in output path', stats.presenter?.path === 'spatial-plain', stats.presenter?.path);
	check(backend, 'plain path allocates no presentation attachments', stats.presenter?.attachmentBytes === 0, stats.presenter?.attachmentBytes);
	const plain = await chartChecks(backend, 'stage-plain', page, 0, content);
	await page.close();

	// C. Detached Preview surface.
	page = await open(browser, backend, { scene: 'chart', ev: '0', ink: '0', surface: 'preview' }, errors);
	const preview = await chartChecks(backend, 'preview', page, 0, content);
	await page.close();
	const dMix = content.patch.map((_, i) => deltaE00(mixed.patches[i].rgb, preview.patches[i].rgb));
	const dPlain = content.patch.map((_, i) => deltaE00(plain.patches[i].rgb, preview.patches[i].rgb));
	check(backend, `Stage (mixed), Stage (plain) and Preview agree (max ΔE00 ${Math.max(...dMix, ...dPlain).toFixed(3)})`, Math.max(...dMix, ...dPlain) <= 2);

	// D. Calibrated is unchanged: the accepted default.
	page = await open(browser, backend, { scene: 'chart', ev: 'calibrated', ink: '1' }, errors);
	stats = await page.evaluate(() => window.lf2.stats());
	check(backend, 'calibrated frame takes the calibrated path with no attachments', stats.presenter?.path === 'calibrated' && stats.presenter.attachmentBytes === 0, stats.presenter);
	await chartChecks(backend, 'calibrated', page, null, content);
	await page.close();

	// E. Editor ink: AA, transparency, hidden marks, depth.
	const inkCal = await open(browser, backend, { scene: 'ink', ev: 'calibrated', ink: '1' }, errors);
	const cal = await frame(inkCal, `${backend}-ink-calibrated`);
	await inkCal.close();
	page = await open(browser, backend, { scene: 'ink', ev: '0', ink: '1' }, errors);
	const sp = await frame(page, `${backend}-ink-spatial`);
	stats = await page.evaluate(() => window.lf2.stats());
	evidence.inkStats = stats.presenter;
	check(backend, 'ink scene took the mixed path with five internal draws', stats.presenter.path === 'spatial-mixed' && stats.presenter.lastFrameDraws === 5, stats.presenter);
	const R = content.regions;
	const aaB = regionDiff(sp, cal, R.aaOverBlack);
	check(backend, 'antialiased ink over black matches the calibrated frame', aaB.max <= 1, aaB);
	const aaW = regionDiff(sp, cal, R.aaOverWorld);
	check(backend, 'antialiased ink over a sub-knee World matches the calibrated frame', aaW.max <= 1, aaW);
	const solid = mean(sp, R.inkSolid).rgb;
	check(backend, 'solid ink is ungraded', maxDiff(solid, calibrated8(content.inkRed)) <= 1, { got: solid, want: calibrated8(content.inkRed) });
	const gradedHot = shoulder(grey(4), 0);
	const wantTranslucent = toSrgb8(content.inkTranslucent.map((c, i) => 0.5 * c + 0.5 * gradedHot[i]));
	const gotTranslucent = mean(sp, R.inkTranslucent).rgb;
	check(backend, 'translucent ink composites over the graded World', maxDiff(gotTranslucent, wantTranslucent) <= 2, { got: gotTranslucent, want: wantTranslucent });
	const hot = mean(sp, R.worldHot).rgb;
	check(backend, 'World above the knee is shouldered', maxDiff(hot, spatial8(grey(4), 0)) <= 1, { got: hot, want: spatial8(grey(4), 0) });
	const mid = mean(sp, R.worldMid).rgb;
	check(backend, 'World below the knee is unchanged', maxDiff(mid, calibrated8(grey(0.5))) <= 1, mid);
	const occ = mean(sp, R.occluder).rgb;
	const hidden = mean(sp, R.hiddenInk).rgb;
	check(backend, 'ink behind a nearer World quad stays hidden', maxDiff(hidden, occ) <= 1 && maxDiff(occ, spatial8(grey(content.occluder), 0)) <= 1, { occluder: occ, hidden });
	const front = mean(sp, R.frontInk).rgb;
	check(backend, 'ink in front of a World quad is visible and ungraded', maxDiff(front, calibrated8(content.inkRed)) <= 1, front);
	check(backend, 'World beside the front ink is unchanged', maxDiff(mean(sp, R.frontWorld).rgb, calibrated8(grey(content.frontWorld))) <= 1);
	await page.close();

	await litRun({ backend, check, open, frame, mean, px, errors, browser, evidence });
	await accountingRun({ backend, check, open, settle, errors, browser, evidence });

	check(backend, 'no page or console errors', errors.length === 0, errors.slice(0, 5));
	return evidence;
}

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
const evidence = { chromium: browser.version(), backends: {} };
try {
	for (const backend of only ? [only] : ['webgpu', 'webgl2']) {
		evidence.backends[backend] = await backendRun(browser, backend);
	}
} finally {
	await browser.close();
}
evidence.results = results;
evidence.passed = results.every((r) => r.ok);
await writeFile(join(out, 'evidence.json'), JSON.stringify(evidence, null, 2));
console.log(evidence.passed ? 'ALL PASS' : `FAILED: ${results.filter((r) => !r.ok).length}`);
process.exit(evidence.passed ? 0 : 1);
