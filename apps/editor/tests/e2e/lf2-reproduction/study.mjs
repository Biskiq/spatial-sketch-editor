#!/usr/bin/env node
/**
 * LF2 integrated qualification on the real editor and the seeded LF1 Light & Form Study.
 *   node tests/e2e/lf2-reproduction/study.mjs <lf1-seeds.json> <out-dir> [webgpu|webgl2]
 * Needs `npm run dev:local` and `npx vite-node tests/e2e/lf1-study/seed.ts <seeds.json>`.
 *
 * One journey per backend, every step an assertion (the script exits non-zero on the first
 * run with any failure; it never merely records):
 *   1. observed backend equals the one requested; no page errors;
 *   2. the existing perf-gated counters (`__BISKIQ_SHADOW_STATS__`, `__BISKIQ_PERF_WORK__`,
 *      `__BISKIQ_STAGE_STATS__`, now including the reflection store's PMREM ledger) move on a
 *      real Sky edit (positive control) and do NOT move on a Calibrated→Spatial choice or an
 *      exposure edit: no shadow pass, no PMREM build, no new material/program/texture on an
 *      exposure edit, and the reflection store keeps the same ready target (same optical key);
 *   3. Calibrated vs Spatial Preview frames of the three saved Views: the formerly clipped
 *      pixels keep at least two distinct values, and no view gets brighter-clipped;
 *   4. nonzero exposure persists: Save, cold Load in a fresh browser context, the accepted
 *      response and exposure read back and the Preview frame matches the pre-save frame;
 *   5. Undo and Redo step the exposure and the frame, then a renderer-generation recovery
 *      rebuilds the World from the accepted source with the same response and frame.
 */
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const [seedsPath, out, only] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const seeds = JSON.parse(readFileSync(seedsPath, 'utf8')).filter((s) => !only || s.backend === only);
const VIEWS = ['Doorway', 'Brass and parquet', 'Artwork and lamp'];
const EXPOSURE = 1.5;
const results = {};
const failures = [];
const checks = [];

function check(seed, name, ok, detail) {
	console.log(`${ok ? 'PASS' : 'FAIL'} [${seed}] ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
	checks.push({ backend: seed, name, ok, detail });
	if (!ok) failures.push(`${seed}: ${name}`);
	return ok;
}

const rawOf = async (p) => (await sharp(p).removeAlpha().raw().toBuffer({ resolveWithObject: true })).data;

/** Distinct max-channel values the spatial frame shows at the pixels the calibrated frame clipped. */
async function recovered(calibratedPath, spatialPath) {
	const [a, b] = await Promise.all([rawOf(calibratedPath), rawOf(spatialPath)]);
	const values = new Set();
	let n = 0;
	for (let i = 0; i < a.length; i += 3) {
		if (Math.max(a[i], a[i + 1], a[i + 2]) < 254) continue;
		n += 1;
		values.add(Math.max(b[i], b[i + 1], b[i + 2]));
	}
	return { formerlySaturatedPixels: n, distinctSpatialValues: values.size, spatialRange: values.size ? [Math.min(...values), Math.max(...values)] : null };
}

async function stats(path) {
	const data = await rawOf(path);
	let saturated = 0;
	const bright = new Set();
	for (let i = 0; i < data.length; i += 3) {
		const m = Math.max(data[i], data[i + 1], data[i + 2]);
		if (m >= 254) saturated += 1;
		if (m >= 235) bright.add(m);
	}
	return { saturatedPixels: saturated, distinctValuesAbove234: bright.size };
}

/** Mean absolute channel difference and the fraction of pixels differing by more than 2 codes. */
async function compare(pathA, pathB) {
	const [a, b] = await Promise.all([rawOf(pathA), rawOf(pathB)]);
	let sum = 0;
	let over = 0;
	for (let i = 0; i < a.length; i += 3) {
		const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
		sum += d;
		if (d > 2) over += 1;
	}
	return { meanAbsMax: +(sum / (a.length / 3)).toFixed(4), fractionOver2: +(over / (a.length / 3)).toFixed(5) };
}

const readCounters = (page) =>
	page.evaluate(() => ({
		shadow: window.__BISKIQ_SHADOW_STATS__?.() ?? null,
		work: { ...(window.__BISKIQ_PERF_WORK__?.counts ?? {}) },
		stage: window.__BISKIQ_STAGE_STATS__?.() ?? null,
		renderers: window.__lf2Renderers?.length ?? 0,
	}));

function delta(before, after) {
	const d = {};
	for (const key of ['passes', 'maps', 'invalidations']) d[`shadow.${key}`] = (after.shadow?.[key] ?? 0) - (before.shadow?.[key] ?? 0);
	d['work.render:shadow-update'] = (after.work['render:shadow-update'] ?? 0) - (before.work['render:shadow-update'] ?? 0);
	const m = (s, key) => s.stage?.materials?.[key] ?? 0;
	d['materials.created'] = m(after, 'created') - m(before, 'created');
	d['materials.disposed'] = m(after, 'disposed') - m(before, 'disposed');
	for (const key of ['programs', 'geometries', 'textures']) d[key] = (after.stage?.[key] ?? 0) - (before.stage?.[key] ?? 0);
	d['reflections.builds'] = (after.stage?.reflections?.builds ?? 0) - (before.stage?.reflections?.builds ?? 0);
	d['reflections.ready'] = (after.stage?.reflections?.ready ?? 0) - (before.stage?.reflections?.ready ?? 0);
	d['reflections.failures'] = (after.stage?.reflections?.failures ?? 0) - (before.stage?.reflections?.failures ?? 0);
	return d;
}

async function frames(page, prefix) {
	await page.getByRole('button', { name: 'Preview', exact: true }).click();
	await page.waitForTimeout(2500);
	await page.getByText('Explore freely', { exact: true }).click();
	await page.waitForTimeout(2500);
	await page.getByRole('button', { name: VIEWS[0], exact: true }).click();
	await page.waitForTimeout(3500);
	const files = {};
	for (let n = 1; n <= 3; n += 1) {
		await page.getByRole('button', { name: new RegExp(`^${n} · `) }).click();
		await page.waitForTimeout(5000);
		const file = join(out, `${prefix}-view${n}.png`);
		await page.screenshot({ path: file, clip: { x: 0, y: 0, width: 1400, height: 720 } });
		files[`view${n}`] = { file, ...(await stats(file)) };
	}
	await page.keyboard.press('Escape');
	await page.waitForTimeout(1500);
	return files;
}

/** One Preview frame at View 3 (the lamp and Artwork), for before/after equality. */
async function lampFrame(page, name) {
	await page.getByRole('button', { name: 'Preview', exact: true }).click();
	await page.waitForTimeout(2500);
	await page.getByText('Explore freely', { exact: true }).click();
	await page.waitForTimeout(2500);
	await page.getByRole('button', { name: VIEWS[0], exact: true }).click();
	await page.waitForTimeout(3500);
	await page.getByRole('button', { name: /^3 · / }).click();
	await page.waitForTimeout(5000);
	const file = join(out, `${name}.png`);
	await page.screenshot({ path: file, clip: { x: 0, y: 0, width: 1400, height: 720 } });
	await page.keyboard.press('Escape');
	await page.waitForTimeout(1500);
	return file;
}

const envControl = (page) => page.locator('[data-stage-environment-control]');
const environmentOpen = async (page) => (await envControl(page).getAttribute('aria-expanded')) === 'true';
/** Idempotent: leaves the Environment popover open, whatever state the Stage was in. */
const openEnvironment = async (page) => {
	if (!(await environmentOpen(page))) await envControl(page).click();
	await page.locator('[data-display-response], .sky').first().waitFor({ timeout: 15_000 });
	await page.waitForTimeout(500);
};
const closeEnvironment = async (page) => {
	if (await environmentOpen(page)) await envControl(page).click();
	await page.waitForTimeout(500);
};
/** Counters once the World has stopped working: two reads 1.5 s apart agree. */
async function settledCounters(page) {
	let previous = JSON.stringify(await readCounters(page));
	for (let i = 0; i < 8; i += 1) {
		await page.waitForTimeout(1500);
		const next = await readCounters(page);
		if (JSON.stringify(next) === previous) return next;
		previous = JSON.stringify(next);
	}
	throw new Error('The World never settled');
}
const readMode = (page) => page.locator('[data-display-response]').first().getAttribute('data-display-response');
const readExposure = async (page) => {
	const out = page.locator('[data-display-exposure]').first();
	return (await out.count()) === 0 ? null : (await out.textContent())?.trim();
};
const exposureText = (ev) => `${ev > 0 ? '+' : ''}${ev.toFixed(1)} EV`;
const setExposure = async (page, ev) => {
	const slider = page.locator('.display input[type="range"]').first();
	await slider.fill(String(ev));
	await slider.dispatchEvent('change');
	await page.waitForTimeout(1500);
};

async function openProject(browser, seed, errors) {
	const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
	await ctx.addInitScript(() => {
		window.__BISKIQ_PERF__ = { enabled: true };
		window.__lf2Renderers = [];
		window.__BISKIQ_PERF_ON_RENDERER__ = (renderer, surface) => window.__lf2Renderers.push({ renderer, surface });
	});
	if (seed.backend === 'webgl2') await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true }));
	const page = await ctx.newPage();
	page.on('pageerror', (e) => errors.push(String(e)));
	page.on('console', (m) => {
		if (m.type() === 'error' && !/DevTools|favicon|Device Lost|lf2 witness/i.test(m.text())) errors.push(m.text());
	});
	await page.goto(`${seed.editor}/`);
	const login = await ctx.request.post(`${seed.editor}/api/auth/login`, { data: { username: seed.username, password: seed.password }, headers: { Origin: seed.editor } });
	if (!login.ok()) throw new Error(`login ${login.status()}`);
	await page.goto(`${seed.editor}/project/${seed.projectId}/spatial`, { waitUntil: 'domcontentloaded' });
	await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 90_000 });
	await page.waitForTimeout(3000);
	return { ctx, page };
}

const saveHost = (page) => page.locator('[data-head-save]').first();
async function saveNow(page) {
	const unsaved = (await saveHost(page).getAttribute('data-unsaved')) !== null;
	if (unsaved) await page.locator('[data-head-save-button]').first().click();
	await page.locator('[data-head-save][data-save-status="saved"]').first().waitFor({ state: 'attached', timeout: 90_000 });
	return { wasUnsaved: unsaved, status: await saveHost(page).getAttribute('data-save-status') };
}

const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'] });
try {
	for (const seed of seeds) {
		const tag = seed.backend;
		const errors = [];
		const r = { requested: seed.backend };
		results[tag] = r;
		let { ctx, page } = await openProject(browser, seed, errors);
		r.backend = await page.locator('[data-canvas-host]').first().getAttribute('data-backend');
		check(tag, 'observed backend equals the requested backend', r.backend === seed.backend, r.backend);

		// Counters: baseline, then a positive control (a real optical edit) that is undone.
		let base = await settledCounters(page);
		check(tag, 'perf-gated counters are live (shadow stats, work ledger, stage stats, reflection ledger)', base.shadow !== null && base.stage !== null && base.stage.reflections !== null && 'render:shadow-update' in base.work, { shadow: base.shadow, reflections: base.stage?.reflections });
		await openEnvironment(page);
		const haze = page.locator('.range:has-text("Haze") input[type="range"]').first();
		const hazeBefore = Number(await haze.inputValue());
		// The Sky ranges commit on a gesture: a keyboard step is one gesture.
		await haze.focus();
		await page.keyboard.press(hazeBefore >= 100 ? 'ArrowLeft' : 'ArrowRight');
		await page.waitForTimeout(3000);
		const afterHaze = await settledCounters(page);
		r.positiveControl = delta(base, afterHaze);
		check(tag, 'positive control: a real Sky edit moves the shadow counters', r.positiveControl['shadow.passes'] >= 1 && r.positiveControl['work.render:shadow-update'] >= 1, r.positiveControl);
		// The first accepted Scene edit of a session recompiles the layout once (no prepared
		// layout to reuse yet), whatever the edit is. This Sky edit is that warm-up and a control;
		// it is kept, so everything measured below is a steady-state edit.
		// A second control: a different Sky preset rebuilds the PMREM, then Undo.
		const tiles = page.locator('.tiles button[aria-pressed="false"]:not([aria-label="Studio"])');
		const buildsBefore = await settledCounters(page);
		await tiles.first().click();
		const afterPreset = await settledCounters(page);
		r.presetControl = delta(buildsBefore, afterPreset);
		check(tag, 'positive control: a different Sky preset moves the PMREM build counter', r.presetControl['reflections.builds'] >= 1, r.presetControl);
		await closeEnvironment(page);

		// Calibrated frames.
		await openEnvironment(page);
		r.modeBefore = await readMode(page);
		check(tag, 'the Study starts Calibrated', r.modeBefore === 'calibrated', r.modeBefore);
		await closeEnvironment(page);
		r.calibrated = await frames(page, `${tag}-calibrated`);

		// Choose Spatial: no optical work.
		await openEnvironment(page);
		const beforeChoose = await settledCounters(page);
		await page.getByRole('button', { name: 'Spatial', exact: true }).click();
		const afterChoose = await settledCounters(page);
		r.modeAfterChoose = await readMode(page);
		r.chooseDelta = delta(beforeChoose, afterChoose);
		check(tag, 'Calibrated → Spatial: response reads spatial-v1', r.modeAfterChoose === 'spatial-v1', r.modeAfterChoose);
		for (const key of ['shadow.passes', 'shadow.maps', 'shadow.invalidations', 'work.render:shadow-update', 'reflections.builds', 'reflections.ready', 'reflections.failures']) {
			check(tag, `Calibrated → Spatial: ${key} unchanged`, r.chooseDelta[key] === 0, r.chooseDelta[key]);
		}
		await page.screenshot({ path: join(out, `${tag}-stage-spatial.png`) });
		await closeEnvironment(page);
		r.spatial = await frames(page, `${tag}-spatial`);
		r.recovered = {};
		for (const v of ['view1', 'view2', 'view3']) {
			if (r.calibrated[v].saturatedPixels > 0) {
				r.recovered[v] = await recovered(r.calibrated[v].file, r.spatial[v].file);
				check(tag, `${v}: at least two formerly saturated values are distinguishable`, r.recovered[v].distinctSpatialValues >= 2, r.recovered[v]);
				check(tag, `${v}: Spatial no more clipped than Calibrated`, r.spatial[v].saturatedPixels < r.calibrated[v].saturatedPixels, [r.calibrated[v].saturatedPixels, r.spatial[v].saturatedPixels]);
			}
		}
		check(tag, 'at least one View carried a clipped highlight to recover', Object.keys(r.recovered).length > 0);

		// Nonzero exposure: edits move no optical counter, no material, no program.
		await openEnvironment(page);
		await setExposure(page, EXPOSURE);
		const mid = await settledCounters(page);
		await setExposure(page, -1);
		await setExposure(page, EXPOSURE);
		const afterExposure = await settledCounters(page);
		r.exposureDelta = delta(mid, afterExposure);
		for (const [key, value] of Object.entries(r.exposureDelta)) {
			check(tag, `two exposure edits: ${key} unchanged`, value === 0, value);
		}
		check(tag, 'exposure edit leaves the renderer generation alone', afterExposure.renderers === mid.renderers, [mid.renderers, afterExposure.renderers]);
		r.exposureRead = await readExposure(page);
		check(tag, `exposure reads ${exposureText(EXPOSURE)}`, r.exposureRead === exposureText(EXPOSURE), r.exposureRead);
		await closeEnvironment(page);
		const preSave = await lampFrame(page, `${tag}-presave-view3`);

		// Save and cold Load.
		r.save = await saveNow(page);
		check(tag, 'the accepted revision is saved', r.save.status === 'saved', r.save);
		await ctx.close();
		({ ctx, page } = await openProject(browser, seed, errors));
		await openEnvironment(page);
		r.coldMode = await readMode(page);
		r.coldExposure = await readExposure(page);
		check(tag, 'cold Load: accepted response is Spatial', r.coldMode === 'spatial-v1', r.coldMode);
		check(tag, `cold Load: accepted exposure is ${exposureText(EXPOSURE)}`, r.coldExposure === exposureText(EXPOSURE), r.coldExposure);
		await closeEnvironment(page);
		const cold = await lampFrame(page, `${tag}-cold-view3`);
		r.coldCompare = await compare(preSave, cold);
		check(tag, 'cold Load: the lamp View matches the pre-save frame', r.coldCompare.meanAbsMax <= 1 && r.coldCompare.fractionOver2 <= 0.01, r.coldCompare);

		// Undo / Redo steps.
		await openEnvironment(page);
		await setExposure(page, -1);
		check(tag, 'edit after cold Load reads −1.0 EV', (await readExposure(page)) === exposureText(-1), await readExposure(page));
		await page.locator('[data-head-undo]').click();
		await page.waitForTimeout(1500);
		await openEnvironment(page);
		r.afterUndo = await readExposure(page);
		check(tag, 'Undo returns the accepted exposure', r.afterUndo === exposureText(EXPOSURE), r.afterUndo);
		await page.locator('[data-head-redo]').click();
		await page.waitForTimeout(1500);
		r.afterRedo = await readExposure(page);
		check(tag, 'Redo reapplies the edit', r.afterRedo === exposureText(-1), r.afterRedo);
		await page.locator('[data-head-undo]').click();
		await page.waitForTimeout(1500);
		r.afterSecondUndo = await readExposure(page);
		check(tag, 'a second Undo returns to the accepted exposure', r.afterSecondUndo === exposureText(EXPOSURE), r.afterSecondUndo);

		// Renderer-generation recovery from the accepted source.
		const generationsBefore = await page.evaluate(() => window.__lf2Renderers.length);
		const lost = await page.evaluate(() => {
			const { renderer } = [...window.__lf2Renderers].reverse().find((r) => r.surface === 'stage');
			const device = renderer.backend.device;
			if (device !== undefined) {
				device.destroy();
				renderer.onDeviceLost({ api: 'WebGPU', message: 'lf2 witness', reason: 'unknown' });
				return 'webgpu';
			}
			renderer.backend.gl?.getExtension('WEBGL_lose_context')?.loseContext();
			return 'webgl2';
		});
		if (lost === 'webgl2') {
			const retry = page.getByRole('button', { name: 'Retry' });
			await retry.waitFor({ timeout: 15_000 }).catch(() => undefined);
			check(tag, 'WebGL2 loss presents the designed Retry', (await retry.count()) === 1);
			await retry.click().catch(() => undefined);
		}
		await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 60_000 });
		await page.waitForTimeout(4000);
		const generationsAfter = await page.evaluate(() => window.__lf2Renderers.length);
		check(tag, `renderer-generation recovery after ${lost} loss builds a new generation`, generationsAfter > generationsBefore, [generationsBefore, generationsAfter]);
		check(tag, 'the recovered generation is the requested backend', (await page.locator('[data-canvas-host]').first().getAttribute('data-backend')) === seed.backend);
		await openEnvironment(page);
		r.recoveredMode = await readMode(page);
		r.recoveredExposure = await readExposure(page);
		check(tag, 'recovered World reads the accepted Spatial response', r.recoveredMode === 'spatial-v1', r.recoveredMode);
		check(tag, `recovered World reads the accepted ${exposureText(EXPOSURE)}`, r.recoveredExposure === exposureText(EXPOSURE), r.recoveredExposure);
		await closeEnvironment(page);
		const recoveredFrame = await lampFrame(page, `${tag}-recovered-view3`);
		r.recoveredCompare = await compare(preSave, recoveredFrame);
		check(tag, 'recovered World frame matches the pre-loss frame', r.recoveredCompare.meanAbsMax <= 1 && r.recoveredCompare.fractionOver2 <= 0.01, r.recoveredCompare);
		const saved = await saveHost(page).getAttribute('data-unsaved');
		check(tag, 'recovery and Undo/Redo leave nothing unsaved', saved === null, saved);

		r.errors = errors.slice(0, 5);
		check(tag, 'no page or console errors', errors.length === 0, r.errors);
		await ctx.close();
	}
} finally {
	await browser.close();
}
writeFileSync(join(out, 'study-results.json'), JSON.stringify({ results, checks }, null, 1));
console.log(failures.length === 0 ? 'ALL PASS' : `FAILED (${failures.length}): ${failures.join('; ')}`);
process.exit(failures.length === 0 ? 0 : 1);
