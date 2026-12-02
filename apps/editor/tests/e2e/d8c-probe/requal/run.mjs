#!/usr/bin/env node
/**
 * D8c requalification driver.
 *
 *   node tests/e2e/d8c-probe/requal/run.mjs <plan.json> <out-dir>
 *
 * A plan is `{ backends: ['webgpu','webgl2'], scenarios: [{ id, params }] }`,
 * where `params` are the probe page's query parameters. For every scenario and
 * backend the driver:
 *   1. loads the page and awaits `__D8C_READY__` (one awaited evaluate — no
 *      polling during renderer initialization);
 *   2. takes a lossless PNG, waits 20 observed frames, takes another, and
 *      repeats until two consecutive captures agree (≤ 0.05% of pixels differ
 *      by more than 2/255) — the stability proof;
 *   3. captures the region mask once per geometry key;
 *   4. writes per-region metrics, the probe record and the audit.
 * Results append to `<out-dir>/results.jsonl`; existing ids are skipped.
 */
import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { decodePng } from './png.mjs';
import { classify, pixelDiff, regionMetrics } from './metrics.mjs';

const [planPath, outDir] = process.argv.slice(2);
if (!planPath || !outDir) throw new Error('usage: run.mjs <plan.json> <out-dir>');
const plan = JSON.parse(readFileSync(planPath, 'utf8'));
const base = process.env.D8C_PROBE_BASE ?? 'http://127.0.0.1:5321';
mkdirSync(join(outDir, 'png'), { recursive: true });
mkdirSync(join(outDir, 'mask'), { recursive: true });
const resultsPath = join(outDir, 'results.jsonl');
const done = new Set(
	existsSync(resultsPath)
		? readFileSync(resultsPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).key)
		: []
);

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']
});
const contexts = {};
for (const backend of plan.backends ?? ['webgpu']) {
	const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
	if (backend === 'webgl2') {
		await context.addInitScript(() => {
			Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
		});
	}
	contexts[backend] = context;
}

const GEOMETRY_KEYS = ['candidate', 'world', 'view', 'ceiling', 'floor', 'paint', 'variant'];
const maskCache = new Map();

async function load(backend, params) {
	const page = await contexts[backend].newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push(`console: ${message.text()}`);
	});
	const query = new URLSearchParams({ hud: '0', ...params });
	await page.goto(`${base}/tests/e2e/d8c-probe/index-fixture.html?${query}`, { waitUntil: 'domcontentloaded' });
	await page.waitForFunction(() => window.__D8C_READY__ !== undefined, null, { polling: 250, timeout: 30_000 });
	const record = await page.evaluate(() =>
		Promise.race([
			window.__D8C_READY__.then((r) => JSON.parse(JSON.stringify(r))),
			new Promise((_, reject) => setTimeout(() => reject(new Error('ready timeout 75s')), 75_000))
		]).catch((error) => ({ status: 'failed', error: String(error), late: JSON.parse(JSON.stringify(window.__D8C_PROBE__ ?? null)) }))
	);
	return { page, record, errors };
}

async function stableCapture(page) {
	let previous = await page.screenshot({ type: 'png' });
	let attempts = 0;
	let diff = null;
	while (attempts < 6) {
		await page.evaluate(() => window.__D8C_FRAMES__(20));
		const next = await page.screenshot({ type: 'png' });
		diff = pixelDiff(decodePng(previous), decodePng(next));
		attempts += 1;
		previous = next;
		if (diff.fraction <= 0.0005) return { png: next, stable: true, attempts, diff };
	}
	return { png: previous, stable: false, attempts, diff };
}

async function maskFor(backend, params) {
	const key = `${backend}|${GEOMETRY_KEYS.map((k) => params[k] ?? '').join('|')}`;
	if (maskCache.has(key)) return maskCache.get(key);
	const file = join(outDir, 'mask', `${key.replaceAll('|', '__')}.png`);
	let png;
	if (existsSync(file)) png = readFileSync(file);
	else {
		const { page, record } = await load(backend, { ...params, mask: '1', state: 'off' });
		if (record.status !== 'ready') throw new Error(`mask not ready: ${record.error}`);
		png = (await stableCapture(page)).png;
		await page.close();
		writeFileSync(file, png);
	}
	const classes = classify(decodePng(png));
	maskCache.set(key, classes);
	return classes;
}

for (const backend of plan.backends ?? ['webgpu']) {
	for (const scenario of plan.scenarios) {
		const key = `${scenario.id}@${backend}`;
		if (scenario.backends && !scenario.backends.includes(backend)) continue;
		if (done.has(key)) continue;
		const started = Date.now();
		let entry;
		try {
			const { page, record, errors } = await load(backend, scenario.params);
			if (record.status !== 'ready') {
				entry = { key, id: scenario.id, backend, params: scenario.params, status: record.status, error: record.error, late: record.late, errors };
				await page.close();
			} else {
				const capture = await stableCapture(page);
				await page.close();
				const file = join(outDir, 'png', `${key.replaceAll('@', '__')}.png`);
				writeFileSync(file, capture.png);
				const classes = await maskFor(backend, scenario.params);
				entry = {
					key,
					id: scenario.id,
					backend,
					params: scenario.params,
					status: 'ready',
					observedBackend: record.backend,
					stable: capture.stable,
					stabilityAttempts: capture.attempts,
					stabilityDiff: capture.diff,
					renderedFrames: record.renderedFrames,
					drawCalls: record.drawCalls,
					triangles: record.triangles,
					mountAudit: record.mountAudit,
					emitterAudit: record.emitterAudit,
					materials: record.materials,
					fixtureParts: record.fixtureParts,
					metrics: regionMetrics(decodePng(capture.png), classes),
					errors,
					ms: Date.now() - started
				};
			}
		} catch (error) {
			entry = { key, id: scenario.id, backend, params: scenario.params, status: 'driver-error', error: String(error) };
		}
		appendFileSync(resultsPath, JSON.stringify(entry) + '\n');
		const m = entry.metrics;
		console.log(
			key,
			entry.status,
			entry.observedBackend ?? '',
			entry.stable === undefined ? '' : `stable=${entry.stable}/${entry.stabilityAttempts}`,
			m ? `fix=${m.fixture.meanLin ?? '-'} ceil=${m.ceiling.meanLin ?? '-'}/${m.ceiling.white ?? '-'} wall=${m.wall.meanLin ?? "-"}/${m.wall.white ?? "-"} recv=${m.receiver.meanLin ?? "-"} floor=${m.floor.meanLin ?? "-"}` : entry.error ?? ''
		);
	}
}
await browser.close();
