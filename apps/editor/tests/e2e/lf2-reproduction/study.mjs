#!/usr/bin/env node
/**
 * LF2 integrated before/after on the LF1 Light & Form Study.
 *   node tests/e2e/lf2-reproduction/study.mjs <lf1-seeds.json> <out-dir> [webgpu|webgl2]
 * Needs `npm run dev:local` and `npx vite-node tests/e2e/lf1-study/seed.ts <seeds.json>`.
 * Chooses Spatial through the real Environment control, Undoes it, and compares Preview frames.
 */
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const [seedsPath, out, only] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const seeds = JSON.parse(readFileSync(seedsPath, 'utf8')).filter((s) => !only || s.backend === only);
const VIEWS = ['Doorway', 'Brass and parquet', 'Artwork and lamp'];
const results = {};

/** Distinct max-channel values the spatial frame shows at the pixels the calibrated frame clipped. */
async function recovered(calibratedPath, spatialPath) {
	const read = async (p) => (await sharp(p).removeAlpha().raw().toBuffer({ resolveWithObject: true })).data;
	const [a, b] = await Promise.all([read(calibratedPath), read(spatialPath)]);
	const values = new Set();
	let n = 0;
	for (let i = 0; i < a.length; i += 3) {
		if (Math.max(a[i], a[i + 1], a[i + 2]) < 254) continue;
		n += 1;
		values.add(Math.max(b[i], b[i + 1], b[i + 2]));
	}
	return { formerlySaturatedPixels: n, distinctSpatialValues: values.size, spatialRange: [Math.min(...values), Math.max(...values)] };
}

async function stats(path) {
	const { data } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	let saturated = 0;
	const bright = new Set();
	for (let i = 0; i < data.length; i += 3) {
		const m = Math.max(data[i], data[i + 1], data[i + 2]);
		if (m >= 254) saturated += 1;
		if (m >= 235) bright.add(m);
	}
	return { saturatedPixels: saturated, distinctValuesAbove234: bright.size };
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

const readMode = (page) => page.locator('[data-display-response]').first().getAttribute('data-display-response');

const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'] });
try {
	for (const seed of seeds) {
		const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
		if (seed.backend === 'webgl2') await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true }));
		const page = await ctx.newPage();
		const errors = [];
		page.on('pageerror', (e) => errors.push(String(e)));
		page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
		await page.goto(`${seed.editor}/`);
		const login = await ctx.request.post(`${seed.editor}/api/auth/login`, { data: { username: seed.username, password: seed.password }, headers: { Origin: seed.editor } });
		if (!login.ok()) throw new Error(`login ${login.status()}`);
		await page.goto(`${seed.editor}/project/${seed.projectId}/spatial`, { waitUntil: 'domcontentloaded' });
		await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 90_000 });
		const backend = await page.locator('[data-canvas-host]').getAttribute('data-backend');
		await page.waitForTimeout(3000);
		const r = { backend, requested: seed.backend };
		r.calibrated = await frames(page, `${seed.backend}-calibrated`);
		await page.locator('[data-stage-environment-control]').click();
		await page.waitForTimeout(800);
		r.modeBefore = await readMode(page);
		await page.getByRole('button', { name: 'Spatial', exact: true }).click();
		await page.waitForTimeout(1500);
		r.modeAfterChoose = await readMode(page);
		await page.screenshot({ path: join(out, `${seed.backend}-stage-spatial.png`) });
		await page.locator('[data-stage-environment-control]').click();
		await page.waitForTimeout(500);
		r.spatial = await frames(page, `${seed.backend}-spatial`);
		await page.locator('[data-head-undo]').click();
		await page.waitForTimeout(1500);
		await page.locator('[data-stage-environment-control]').click();
		await page.waitForTimeout(800);
		r.modeAfterUndo = await readMode(page);
		r.errors = errors.filter((e) => !/DevTools|favicon/i.test(e)).slice(0, 5);
		r.recovered = {};
		for (const v of ['view1', 'view2', 'view3']) if (r.calibrated[v].saturatedPixels > 0) r.recovered[v] = await recovered(r.calibrated[v].file, r.spatial[v].file);
		results[seed.backend] = r;
		await ctx.close();
	}
} finally {
	await browser.close();
}
writeFileSync(join(out, 'study-results.json'), JSON.stringify(results, null, 1));
for (const [b, r] of Object.entries(results)) {
	console.log(b, r.backend, r.modeBefore, '→', r.modeAfterChoose, '→ undo', r.modeAfterUndo, 'errors', r.errors.length);
	console.log(' recovered', JSON.stringify(r.recovered));
	for (const v of ['view1', 'view2', 'view3']) console.log(' ', v, 'calibrated', JSON.stringify([r.calibrated[v].saturatedPixels, r.calibrated[v].distinctValuesAbove234]), 'spatial', JSON.stringify([r.spatial[v].saturatedPixels, r.spatial[v].distinctValuesAbove234]));
}
